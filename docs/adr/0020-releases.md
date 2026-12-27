# 0020: A tag publishes signed images and a chart, without a signing key

- Status: Accepted on 2026-12-27
- Date: 2026-12-27

## Context

Others should be able to install Tollgate without building it. They must be able to trust that the images come from this repository, were tested, and hold nothing that does not belong there. One person works on this project, so a release must not need many steps by hand.

## Decision

- A tag such as `v0.1.0` starts one workflow. It refuses a commit that is not on `main`, or whose tests did not all pass.
- It scans both images before anything is published. Then it publishes them in the GitHub registry for everybody, for Intel and ARM, with the list of their parts (SBOM).
- The chart names the images by their digests.
- Images and chart are signed with cosign. GitHub confirms the identity of the workflow, so there is no key to keep.

## Alternatives considered

- **Publishing each change of `main`.**
- **Docker Hub.**
- **A signing key as a secret of the repository.**
- **Tags instead of digests in the chart.**
- **A tool that writes versions and release notes from the commit messages.**

## Advantages

- Nobody can publish by accident, and no password or key exists that could leak.
- What was tested, scanned, and installed is the same commit, and a user can check that.
- The chart can never install another image than the one it was released with.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Each change of `main` | Always the newest | Nobody needs it, and every version would need care |
| Docker Hub | Known to more people | One more account and password. It also limits downloads |
| A signing key | Can be checked without the internet | It must be stored, renewed, and can be stolen |
| Tags in the chart | Easier to read | A tag can be moved to another image |
| Automatic versions | Less to do by hand | One more tool for a few releases |

The signature names the repository and the workflow in a public log. That is fine for a public project.

## Implementation

- [`release.yml`](../../.github/workflows/release.yml): the whole way. Its actions from others are pinned to a commit, because this job can publish.
- [`images.py`](../../tests/helm/images.py): what must not be in an image. Each pull request runs it too.
- [`release.py`](../../deploy/helm/release.py) writes the version and the digests into the chart.
- The [deployment guide](../../deploy/README.md#check-who-made-it) tells how to check a signature.

## Consequences

- The images are built a second time to publish them, from the same commit. Only the Intel image is scanned.
- If the workflow fails in the middle, a part of the version is already public. Then the next number is used.
- A vulnerability that becomes known later does not stop an old release. Somebody must publish a new one.
- There is no production, so there is no approval step. A company would add one before its own installation.
