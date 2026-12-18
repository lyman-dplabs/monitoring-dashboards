# Pharos-Monitor dashboards

Use the existing Prometheus data source if it already carries the series below. No new database or CubeNet component is needed. The application exporters, business rules, alert delivery and credentials stay with their operators.

## Choose one source for each series

- **Existing central metrics**. Skip scrape changes when the jobs and labels match.
- **Federation**. Merge the job in [federation.yml](federation.yml) into the central scrape_configs list. Replace the example source with a private, access-controlled Prometheus endpoint. Keep honor_labels enabled. Configure TLS and authentication at the approved proxy. The job imports only the selected series. Verify the source recording rules are present.
- **Direct host scraping**. Use [nodes.yml](nodes.yml) for host resources if no other job imports those series. Replace each example target with the private Linux node exporter address. Enable cpu, meminfo, diskstats, filesystem and netdev. Restrict ingress to the scraper. This option alone does not supply application metrics.

Validate the merged configuration with promtool check config, reload with the standard pipeline and check target health. Never scrape the same series both directly and through federation.

## Expected metric contract

| Job | Required labels and series |
| --- | --- |
| `backup-production-node` | host aliases cm1 through cm4, am1, am2 and redis. Supply up and node CPU, memory, filesystem, disk and network counters. |
| `pharos-monitor-exporter` | up and exporter_fetch_ok_total, exporter_fetch_fail_total, exporter_fetch_last_latency_seconds |
| `backup-shard-progress` | shard values g1, g2, g3 and all. Include `backup_shard_*` plus `backup:shard_sample_fresh` and `backup:shard_lag_blocks`. Preserve instance and source. |
| `pharos-monitor-tcp-probes` | probe_success with component equal to redis |
| `alertmanager` | host aliases alertmanager-1 and alertmanager-2, up and Alertmanager cluster and delivery metrics |

The aliases are logical labels. Map them in the private configuration. For different fleet sizes update the overview selectors and thresholds together. Use an isolated data source or add matching environment filters to every query and dashboard variable to avoid combining fleets.

## Import and verify

For an existing installation, update any provisioning paths to the new JSON filenames. Reimport both dashboards with their original UIDs to apply the Pharos-Monitor titles and tags. Keep the job names and metric identifiers above unchanged.

1. Export any existing dashboards with matching UIDs. Import [Host resources](Pharos-Monitor-hosts.json) and [Production overview](Pharos-Monitor-overview.json) into the same Grafana folder. Keep the UIDs for cross-links. Choose the intended Prometheus data source in both dashboards.
2. Check `sum(up{job="backup-production-node"})` against the expected host count. Verify the host selector, CPU, memory, filesystem, disk I/O and network panels after five minutes. Adjust interface and disk filters for your OS.
3. Check exporter availability, fresh shard samples, leader counts, Redis probes and Alertmanager health against the source. Missing data is not a healthy zero. Review the 24-hour trends after a day of collection.
4. To revert, restore the saved dashboards and prior scrape configuration, validate and reload. Leave the source exporters and alert routes running.
