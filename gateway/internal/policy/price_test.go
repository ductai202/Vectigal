package policy

import (
	"testing"
)

// The prices of a model of OpenAI, scaled: writing to the cache costs more than new input.
var fourPrices = Price{
	Version: 1, InputMicroUSDPerMTok: 4_000_000, OutputMicroUSDPerMTok: 16_000_000,
	CachedInputMicroUSDPerMTok: new(int64(400_000)), CacheWriteMicroUSDPerMTok: new(int64(5_000_000)),
}

func TestCostIsRoundedUpOnce(t *testing.T) {
	price := Price{InputMicroUSDPerMTok: 150_000, OutputMicroUSDPerMTok: 600_000}
	for _, test := range []struct{ input, output, want int64 }{
		{0, 0, 0}, {1, 0, 1}, {1, 1, 1}, {1_000_000, 1_000_000, 750_000}, {1_000_001, 0, 150_001}, {10, 10, 8}, {-5, 10, 6},
	} {
		if got := price.Cost(Tokens{Input: test.input, Output: test.output}); got != test.want {
			t.Errorf("Cost(%d, %d) = %d, want %d", test.input, test.output, got, test.want)
		}
		if got := price.Most(test.input, test.output); got != test.want {
			t.Errorf("Most(%d, %d) = %d, want %d", test.input, test.output, got, test.want)
		}
	}
	if got := (Price{InputMicroUSDPerMTok: 10_000_000_000}).Most(1<<62, 1<<62); got != MostMicroUSD {
		t.Errorf("a huge cost = %d", got)
	}
	if got := (Price{}).Most(1<<62, 1<<62); got != 0 {
		t.Errorf("a free model costs %d", got)
	}
}

func TestCachedInputHasItsOwnPrices(t *testing.T) {
	onlyRead := fourPrices
	onlyRead.CacheWriteMicroUSDPerMTok = nil
	free := fourPrices
	free.CachedInputMicroUSDPerMTok = new(int64)
	plain := fourPrices
	plain.CachedInputMicroUSDPerMTok, plain.CacheWriteMicroUSDPerMTok = nil, nil
	for name, test := range map[string]struct {
		price  Price
		tokens Tokens
		want   int64
	}{
		"nothing cached":       {fourPrices, Tokens{Input: 100, Output: 10}, 560},
		"read":                 {fourPrices, Tokens{Input: 100, Cached: 60, Output: 10}, 4*40 + 24 + 160},
		"written":              {fourPrices, Tokens{Input: 100, Written: 60, Output: 10}, 4*40 + 300 + 160},
		"both":                 {fourPrices, Tokens{Input: 100, Cached: 50, Written: 50}, 20 + 250},
		"rounded once":         {fourPrices, Tokens{Input: 2, Cached: 1, Written: 1}, 6}, // 0.4 + 5
		"no price for writing": {onlyRead, Tokens{Input: 100, Written: 100}, 400},
		"reading is free":      {free, Tokens{Input: 100, Cached: 100}, 0},
		"no price for either":  {plain, Tokens{Input: 100, Cached: 50, Written: 50}, 400},
	} {
		if got := test.price.Cost(test.tokens); got != test.want {
			t.Errorf("%s: %d, want %d", name, got, test.want)
		}
	}
}

// Covers INV-08: with counts that cannot be right, the client pays the highest price.
func TestImpossibleCacheCountsCostTheHighestPrice(t *testing.T) {
	for _, tokens := range []Tokens{
		{Input: 100, Cached: 101}, {Input: 100, Written: 101}, {Input: 100, Cached: 60, Written: 60},
		{Input: 100, Cached: -1}, {Input: 100, Written: -1}, {Input: 100, Cached: 1 << 62, Written: 1 << 62}, {Input: 100, Cached: 200, Written: -150},
	} {
		if tokens.Possible() {
			t.Errorf("%+v is taken as possible", tokens)
		}
		if got := fourPrices.Cost(tokens); got != 500 {
			t.Errorf("Cost(%+v) = %d, want 500", tokens, got)
		}
	}
	if !(Tokens{Input: 100, Cached: 60, Written: 40}).Possible() {
		t.Error("a fully cached request is possible")
	}
}

// Covers INV-12: whatever is cached, the reservation was enough.
func TestTheReservationCoversEveryKindOfInput(t *testing.T) {
	dearRead := fourPrices // no provider does this, but nothing forbids it
	dearRead.CachedInputMicroUSDPerMTok = new(int64(9_000_000))
	for _, price := range []Price{fourPrices, dearRead, {InputMicroUSDPerMTok: 3_333_333, CacheWriteMicroUSDPerMTok: new(int64(1))}} {
		const input = 100
		most := price.Most(input, 10)
		for cached := range int64(input + 1) {
			for written := range input + 1 - cached {
				if got := price.Cost(Tokens{Input: input, Cached: cached, Written: written, Output: 10}); got > most {
					t.Fatalf("%d cached and %d written cost %d, but only %d was reserved", cached, written, got, most)
				}
			}
		}
	}
}

func TestNewPricesInASnapshot(t *testing.T) {
	const old = `"output_micro_usd_per_mtok": 0`
	for extra, valid := range map[string]bool{
		`, "cached_input_micro_usd_per_mtok": 0, "cache_write_micro_usd_per_mtok": 5`: true,
		`, "cached_input_micro_usd_per_mtok": -1`:                                     false,
		`, "cache_write_micro_usd_per_mtok": -1`:                                      false,
		`, "cache_write": 1`:                                                          false,
		``:                                                                            true,
	} {
		document := replace(t, example(t), old, old+extra)
		if _, err := Parse([]byte(document), devOptions); (err == nil) != valid {
			t.Errorf("%q: %v", extra, err)
		}
	}
}

func TestAnswerTimeout(t *testing.T) {
	const next = `"context_tokens":`
	for value, valid := range map[string]bool{"1": true, "600": true, "0": false, "601": false, "-1": false} {
		document := replace(t, example(t), next, `"answer_timeout_seconds": `+value+`, `+next)
		s, err := Parse([]byte(document), devOptions)
		if (err == nil) != valid {
			t.Errorf("%s: %v", value, err)
		}
		if valid && s.Deployments[0].AnswerTimeout() <= 0 {
			t.Errorf("%s is ignored", value)
		}
	}
}
