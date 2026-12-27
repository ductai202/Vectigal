package api

import (
	"encoding/json/v2"
	"testing"
)

func TestCacheCounts(t *testing.T) {
	for details, want := range map[string]struct {
		read, written int64
		ok            bool
	}{
		`{}`:   {0, 0, true},
		`null`: {0, 0, true},
		`{"cached_tokens":3,"cache_write_tokens":4,"audio_tokens":0}`: {3, 4, true},
		`{"cached_tokens":3,"cache_write_tokens":null}`:               {3, 0, true},
		`{"cached_tokens":-3}`:                                        {-3, 0, true}, // whoever sets the price refuses it
		`{"cached_tokens":"3"}`:                                       {0, 0, false},
		`{"cached_tokens":1.5}`:                                       {0, 0, false},
		`7`:                                                           {0, 0, false},
	} {
		var usage Usage
		if err := json.Unmarshal([]byte(`{"prompt_tokens":9,"prompt_tokens_details":`+details+`}`), &usage); err != nil {
			t.Fatal(err)
		}
		if read, written, ok := usage.Cache(); read != want.read || written != want.written || ok != want.ok {
			t.Errorf("%s = %d, %d, %v", details, read, written, ok)
		}
	}
	if read, written, ok := (&Usage{}).Cache(); read != 0 || written != 0 || !ok {
		t.Errorf("without details = %d, %d, %v", read, written, ok)
	}
}
