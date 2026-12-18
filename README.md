# Monitoring dashboards

Deploy either directory independently with an existing Prometheus and Grafana. Start with [CubeNet on AWS](cubenet/README.md) for the interactive map, or [Pharos-Monitor integration](Pharos-Monitor/README.md) for service and host monitoring.

| Component | What to deploy | Dependencies |
| --- | --- | --- |
| CubeNet | One private web service, one scheduled collector, a read-only probe on each participating observer, one Grafana dashboard | PostgreSQL, SSH, local node query API and Linux socket statistics |
| Pharos-Monitor | Two Grafana dashboards and optional Prometheus jobs | Existing Pharos-Monitor metrics and host exporters |

The map runs as a separate authenticated site linked from Grafana. All panels use built-in visualization types. No public ingress, additional Grafana instance or new Prometheus server is required. Keep target addresses, host keys, credentials, node IDs and snapshots outside the repository.

[Deployment guide in Simplified Chinese](docs/deployment.zh-CN.md)

## Release checklist

1. Run the checks below on Python 3.12 and Node.js. Render private settings in an ephemeral staging directory.
2. Build the CubeNet image from the cubenet directory. Tag it with the Git commit and promote the same digest after staging checks. Deploy Pharos-Monitor dashboard changes independently.
3. Validate the merged Prometheus configuration with promtool and export existing dashboards before import. Review matching dashboard UIDs to avoid accidental overwrites.
4. Run the acceptance checks in each guide. Keep the prior collector and dashboards available until operators accept the new data.

```sh
python -m unittest discover -s cubenet
node --check cubenet/web/app.js
for config in cubenet/prometheus.yml Pharos-Monitor/nodes.yml Pharos-Monitor/federation.yml; do
  promtool check config "$config"
done
```
