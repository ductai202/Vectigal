# Phase 9c Review Guide

Phase 9c is about getting Vectigal to others: tested, scanned, signed, and published with one tag. It also adds a demo that you can show in about four minutes. The [design](../../architecture/kubernetes.md#9c-delivery) says what must stay true. Only one thing changed in the product: the image of the control plane no longer holds the settings of the Development mode.

## Workflow

![A tag must be on main with all tests passed. Then both images are built and scanned, published and signed. The chart names both images. After the release, the signatures are checked without a login](../../architecture/images/phase-9c-release.png)

The architecture is still the [picture of Phase 9a](phase-9a.md#architecture).

## Words, if releases like this are new to you

| Word | Meaning | Close to, for a .NET developer |
| --- | --- | --- |
| Registry (GHCR) | Where images and charts are stored | nuget.org, but for images |
| Digest | The hash of an image. It can never mean another one | The content hash in `packages.lock.json` |
| SBOM | The list of all parts in an image | `dotnet list package --include-transitive` |
| cosign | Signs images and checks signatures | A signed NuGet package |
| OIDC identity of a workflow | GitHub confirms which workflow is running | Managed identity in Azure, instead of a password |

## Reading order

1. [`release.yml`](../../../.github/workflows/release.yml), from top to bottom. Look at `permissions` first.
2. [`images.py`](../../../tests/helm/images.py): what may not be in an image. It found the Development settings.
3. [`release.py`](../../../deploy/helm/release.py): how the digests get into the chart.
4. [`demo.py`](../../../deploy/kind/demo.py): the story of the product in eight steps.
5. [ADR-0020](../../adr/0020-releases.md): why no signing key, and why digests.

## Try it

```sh
python deploy/kind/up.py
python deploy/kind/demo.py
```

To check the signature of a release, see the [deployment guide](../../../deploy/README.md#check-who-made-it).

## Questions to check

- Somebody steals a token that may push to the registry. What does a user who checks signatures see?
- Why does the chart hold a digest and not `0.1.0`?
- Why does the workflow look for the results of the tests, and does not run them again?
- A serious vulnerability in .NET is published tomorrow. What must you do?

What was tested is in the [Phase 9c evidence](../../evidence/phase-9.md#phase-9c).
