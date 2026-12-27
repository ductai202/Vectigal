# Phase 9c Evidence

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: as in [Phase 9a](phase-9a.md)

## Before the first release

| Check | Command | Result |
| --- | --- | --- |
| What must not be in an image | `python tests/helm/images.py tollgate-gateway tollgate-control-plane` | Both clean. Before the change, it found `appsettings.Development.json` in the control plane |
| The same check with an image that is not clean | `python tests/helm/images.py redis:8-alpine` | Refused: runs as root, has a shell |
| An image made for this check, with a hidden shell, a private key, a Docker login, settings for Staging, and the Development mode | `python tests/helm/images.py tollgate-bad-image` | Refused, and all five are named. The first version of the check let all of them pass |
| Whole system, now without that file in the image | `python tests/e2e/policy.py` | Pass |
| The chart gets a version and two digests | `python deploy/helm/release.py 0.2.0 <digest> <digest>`, then `helm template` | The packaged chart names both images by these digests. A wrong digest is refused |
| Demo | `python deploy/kind/demo.py --fast` | 71, 75, and, after the last change, 73 seconds, without the time to explain. Three to five minutes with it is an estimate |

In the demo, an update cut none of 24 streams. A killed gateway cut 4, and refused 8 until it was back, while 20 went on.

## The first release

Not made yet when this file was added. The release comes from a commit on `main`, so its results follow in the next change.

## Limits of this evidence

- Only the Intel images are scanned and run. The ARM images come from the same code, and nobody has started them.
- There is no production, and no approval step was tried.
