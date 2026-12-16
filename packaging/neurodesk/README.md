# Neurodesk recipe

`neurovue/` is the recipe for [NeuroDesk/neurocontainers](https://github.com/NeuroDesk/neurocontainers)
(`recipes/neurovue/`). It installs the `neurovue-web` release tarball and
registers NeuroVue as a Neurodesk web app (`deploy.webapp`), which the
Neurodesk launcher starts with `neurovue start` on `$NEURODESK_WEBAPP_PORT`.

To release a new version:

1. `scripts/package-web.sh` builds `dist-pkg/neurovue-web-<version>-linux-x86_64.tar.gz`
   and its `.sha256`.
2. Attach the tarball to the GitHub release `v<version>`.
3. In the recipe, set `version` (in both `build.yaml` and `fulltest.yaml`) and
   the tarball `sha256`, then open a PR to neurocontainers with `recipes/neurovue/`.

Test locally from a neurocontainers checkout, with `recipes/neurovue/` copied in:

```sh
uv run python builder/validation.py recipes/neurovue/build.yaml
uv run python -m builder build neurovue --recreate
docker save neurovue:<version> -o /tmp/neurovue.tar
apptainer build --force sifs/neurovue_<version>.sif docker-archive:///tmp/neurovue.tar
# needs datalad + git-annex on PATH (fetches ds000001)
uv run python builder/run_tests.py recipes/neurovue/fulltest.yaml \
  --container sifs/neurovue_<version>.sif --no-release-metadata
```

Don't use `sf-test` or `container_tester.py`: they skip the `command:` tests
in `fulltest.yaml` and still exit 0.

To try the server by hand, give Apptainer a scratch home with `--home`.
Exporting `HOME` isn't enough: Apptainer mounts your real home and resets
`HOME` to it, so runs and caches land there.

```sh
NEURODESK_WEBAPP_PORT=8090 apptainer exec --home "$(mktemp -d)" -B /cvmfs \
  sifs/neurovue_<version>.sif neurovue start
```
