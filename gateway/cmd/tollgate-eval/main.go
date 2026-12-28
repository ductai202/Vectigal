package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(runCLI(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func runCLI(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("tollgate-eval", flag.ContinueOnError)
	fs.SetOutput(stderr)

	var (
		datasetPath string
		gatewayURL  string
		keyEnv      string
		keyFile     string
		repeat      int
		outPath     string
		baseline    string
		uploadURL   string
		tokenEnv    string
		tokenFile   string
		showAnswers bool
		timeout     time.Duration
	)

	fs.StringVar(&datasetPath, "dataset", "", "path to evaluation dataset JSON file (required)")
	fs.StringVar(&gatewayURL, "gateway", "", "base URL of the Tollgate gateway, e.g. http://localhost:8080 (required)")
	fs.StringVar(&keyEnv, "key-env", "TOLLGATE_API_KEY", "environment variable holding the gateway API key")
	fs.StringVar(&keyFile, "key-file", "", "path to file containing the gateway API key")
	fs.IntVar(&repeat, "repeat", 1, "number of times to run each case (cases * repeat <= 3000)")
	fs.StringVar(&outPath, "out", "", "path to write result JSON file (writes JSON to stdout if omitted)")
	fs.StringVar(&baseline, "baseline", "", "path to previous result JSON file for regression comparison")
	fs.StringVar(&uploadURL, "upload", "", "control plane evaluation upload URL")
	fs.StringVar(&tokenEnv, "token-env", "TOLLGATE_TOKEN", "environment variable holding the OIDC bearer token for --upload")
	fs.StringVar(&tokenFile, "token-file", "", "path to file containing the OIDC bearer token for --upload")
	fs.BoolVar(&showAnswers, "show-answers", false, "print assistant answers to stderr (never written to result JSON)")
	fs.DurationVar(&timeout, "timeout", 30*time.Second, "per-request HTTP timeout")

	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		_, _ = fmt.Fprintf(stderr, "tollgate-eval: unexpected positional arguments: %s\n", strings.Join(fs.Args(), " "))
		return 2
	}
	if strings.TrimSpace(datasetPath) == "" {
		_, _ = fmt.Fprintln(stderr, "tollgate-eval: --dataset is required")
		return 2
	}
	if strings.TrimSpace(gatewayURL) == "" {
		_, _ = fmt.Fprintln(stderr, "tollgate-eval: --gateway is required")
		return 2
	}
	if repeat < 1 {
		_, _ = fmt.Fprintln(stderr, "tollgate-eval: --repeat must be >= 1")
		return 2
	}
	if timeout <= 0 {
		_, _ = fmt.Fprintln(stderr, "tollgate-eval: --timeout must be > 0")
		return 2
	}

	apiKey, err := loadSecret("API key", keyFile, keyEnv, getenv)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
		return 1
	}

	var uploadToken string
	if strings.TrimSpace(uploadURL) != "" {
		uploadToken, err = loadSecret("upload token", tokenFile, tokenEnv, getenv)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
			return 1
		}
	}

	ds, err := LoadDataset(datasetPath)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
		return 1
	}
	if repeat > MaxTotalRuns/len(ds.Cases) {
		_, _ = fmt.Fprintf(stderr, "tollgate-eval: total runs (%d cases * %d repeat) exceeds maximum of %d\n", len(ds.Cases), repeat, MaxTotalRuns)
		return 1
	}

	var baseResult *Result
	if strings.TrimSpace(baseline) != "" {
		baseResult, err = LoadResult(baseline)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
			return 1
		}
		if baseResult.TestSetSHA256 != ds.SHA256 {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: baseline test_set_sha256 (%s) does not match dataset (%s)\n", baseResult.TestSetSHA256, ds.SHA256)
			return 1
		}
	}

	var answerOut io.Writer
	if showAnswers {
		answerOut = stderr
	}

	client := &http.Client{}
	runner := &Runner{
		Client:     client,
		GatewayURL: gatewayURL,
		APIKey:     apiKey,
		Repeat:     repeat,
		Timeout:    timeout,
		AnswerOut:  answerOut,
	}

	res, err := runner.Run(ctx, ds)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
		return 1
	}

	payload, err := MarshalResult(res)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
		return 1
	}

	if strings.TrimSpace(outPath) != "" {
		if err := os.WriteFile(filepath.Clean(outPath), payload, 0o600); err != nil {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: write output: %v\n", err)
			return 1
		}
	} else {
		if _, err := stdout.Write(payload); err != nil {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: write stdout: %v\n", err)
			return 1
		}
	}

	printSummary(stderr, res)

	if strings.TrimSpace(uploadURL) != "" {
		uploadCtx, cancel := context.WithTimeout(ctx, timeout)
		err := UploadResult(uploadCtx, client, uploadURL, uploadToken, payload)
		cancel()
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
			return 1
		}
		_, _ = fmt.Fprintln(stderr, "tollgate-eval: uploaded evaluation result")
	}

	if baseResult != nil {
		cmp, err := CompareBaseline(baseResult, res)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "tollgate-eval: %v\n", err)
			return 1
		}
		printComparison(stderr, cmp)
		if cmp.HasRegressions() {
			return 1
		}
	}

	return 0
}

func loadSecret(label, filePath, envName string, getenv func(string) string) (string, error) {
	if strings.TrimSpace(filePath) != "" {
		raw, err := os.ReadFile(filepath.Clean(filePath))
		if err != nil {
			return "", fmt.Errorf("read %s file: %w", label, err)
		}
		val := strings.TrimSpace(string(raw))
		if val == "" {
			return "", fmt.Errorf("%s file is empty", label)
		}
		return val, nil
	}
	if strings.TrimSpace(envName) == "" {
		return "", fmt.Errorf("%s environment variable name is empty", label)
	}
	val := strings.TrimSpace(getenv(envName))
	if val == "" {
		return "", errors.New(label + " is not set (check environment variable or file flag)")
	}
	return val, nil
}

func printSummary(w io.Writer, res *Result) {
	var passed, failed, errored int
	for _, c := range res.Cases {
		switch c.Status {
		case "passed":
			passed++
		case "failed":
			failed++
		default:
			errored++
		}
	}
	_, _ = fmt.Fprintf(w, "tollgate-eval: %s (%s) — %d passed, %d failed, %d error (repeat=%d)\n",
		res.TestSetName, res.Model, passed, failed, errored, res.Repeat)
	if res.Incomplete {
		reason := "unknown"
		if res.StopReason != nil {
			reason = *res.StopReason
		}
		_, _ = fmt.Fprintf(w, "tollgate-eval: run incomplete (stop_reason=%s)\n", reason)
	}
}

func printComparison(w io.Writer, cmp *Comparison) {
	_, _ = fmt.Fprintf(w, "baseline comparison: %d regressed to failed, %d regressed to error, %d improved, %d unchanged\n",
		len(cmp.RegressedToFailed), len(cmp.RegressedToError), len(cmp.Improved), cmp.Unchanged)
	if len(cmp.RegressedToFailed) > 0 {
		_, _ = fmt.Fprintf(w, "  regressed (failed): %s\n", strings.Join(cmp.RegressedToFailed, ", "))
	}
	if len(cmp.RegressedToError) > 0 {
		_, _ = fmt.Fprintf(w, "  regressed (error): %s\n", strings.Join(cmp.RegressedToError, ", "))
	}
	if len(cmp.CurrentErrors) > 0 && len(cmp.RegressedToError) == 0 {
		_, _ = fmt.Fprintf(w, "  errors (technical): %s\n", strings.Join(cmp.CurrentErrors, ", "))
	}
}
