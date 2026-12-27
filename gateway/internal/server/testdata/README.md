# Provider responses

The files in `openai` and `anthropic` are **written by hand from the providers' documentation**. They are
not recordings. The unusual parts are deliberate: hidden reasoning, `ping`, an
unknown event type, split words, and running token totals.

Sources, read on 2026-12-25: the OpenAI API specification 2.3.0, and Anthropic's
"Streaming messages" and "Handling stop reasons" pages for API version 2026-10-21.

## Recorded answers

The files in `recorded` are **real answers** of 2026-12-27, from `gpt-6-luna` and
`claude-haiku-5-5`. The answers to a request that is too long come from `gpt-4o-mini`
and `claude-haiku-4-5`. `TestLive` in `live_test.go` wrote them, with the status, a
few headers, and the body.

IDs, signatures, and anything about the account were replaced before the file was
written. `TestNoRecordingHasASecret` looks for keys, mail addresses, and long random
words in every file, and `TestARecordingHasNothingPrivate` shows that this scan finds
a planted one.
