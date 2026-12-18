# CubeNet deployment on AWS

## Resources and access

Start with a private PostgreSQL 16 database, **2 vCPU, 4 GiB RAM, 50 GiB gp3**, automated backups and storage autoscaling. These are initial estimates. At one snapshot per minute, 30 days hold 43,200 snapshots. At 1,000 measured edges per snapshot that is 43.2 million latency rows. Budget for indexes, compressed graphs, WAL and maintenance. Measure after a full day and adjust before cutover.

```sql
SELECT pg_size_pretty(pg_database_size(current_database()));
SELECT count(*) AS snapshots, avg(octet_length(body)) AS mean_bytes FROM snapshots;
SELECT pg_size_pretty(pg_total_relation_size('latency'));
```

Run one web task and one scheduled collector on a private Linux host or equivalent container platform. Start with 1 vCPU and 2 GiB combined and measure peak use. Keep clocks synchronized.

| Source | Destination | Access |
| --- | --- | --- |
| Collector | Approved observer SSH endpoints | TCP 22 or approved SSH route, restricted key |
| Probe on each observer | Local query service | HTTP POST to loopback port 48080 only |
| Collector, web, Grafana | PostgreSQL | TCP 5432 with certificate verification |
| Existing Prometheus | Web service | Private TCP 14516, GET /metrics |
| Authorized users | Identity-aware HTTPS gateway | TCP 443, dedicated topology hostname at / |

The service has no built-in login. Restrict the backend to the gateway and scraper, enforce authentication, request limits and TLS at the gateway, and block external access to /metrics. For a shared network, give Prometheus a dedicated metrics-only proxy route. Keep the node management API on loopback. The probe reads established TCP sessions with ss. HTTP response time cannot substitute for TCP SRTT.

## 1. Prepare the database

Create an empty database named cubenet. In that database, use an administrator to create three login roles. Set passwords through the secret manager or psql's interactive password command. Supply standard libpq settings including PGHOST, PGPORT, PGDATABASE, PGUSER, PGSSLMODE=verify-full, PGSSLROOTCERT and PGPASSFILE. Mount password files read-only with mode 0600 and the runtime UID as owner.

```sql
CREATE ROLE cube_writer LOGIN;
CREATE ROLE cube_web LOGIN;
CREATE ROLE cube_grafana LOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO cube_writer, cube_web, cube_grafana;
```

From the repository root, run as the migration owner with the public schema first on the search path.

```sh
psql -v ON_ERROR_STOP=1 -1 -f cubenet/schema.sql
psql -v ON_ERROR_STOP=1 <<'SQL'
GRANT SELECT, INSERT, DELETE ON snapshots, latency, attempts TO cube_writer;
GRANT SELECT ON snapshots, latency, attempts TO cube_web;
GRANT SELECT ON latency TO cube_grafana;
SQL
```

The collector prunes data older than 30 days during the first 90 seconds of each UTC hour. Monitor database growth and collector errors. A prolonged outage pauses cleanup. A failed database write loses that collection interval. This guide starts with an empty history. Keep any historical migration separate and private.

## 2. Install the observer probe

On each approved Linux observer install Python 3 and iproute2. The service account must be able to run ss -HtinO state established in the node network namespace and read the default network query API. Test under that account. From a checkout on the observer, install the probe as a root-owned executable.

```sh
sudo install -o root -g root -m 0755 cubenet/probe.py /usr/local/bin/cubenet-probe
/usr/local/bin/cubenet-probe | python3 -c 'import base64,gzip,json,sys; print(json.loads(gzip.decompress(base64.b64decode(sys.stdin.buffer.read())))["own"][:16])'
```

Verify the displayed pseudonymous ID against the trusted observer inventory. Pin it privately. Use a dedicated restricted SSH key with a forced command on each observer. An authorized_keys entry has this form.

```text
restrict,command="/usr/local/bin/cubenet-probe" ssh-ed25519 REPLACE_WITH_COLLECTOR_PUBLIC_KEY
```

Mount a verified known_hosts file, private key and SSH config in /home/monitor/.ssh on the collector only. Configure Host observer-one with HostName, User, IdentityFile and IdentitiesOnly yes. Verify the host key out of band. The collector uses strict host key checks and noninteractive authentication.

## 3. Build and run

Use private deployment copies. Replace https://grafana.example.invalid in web/index.html and https://topology.example.invalid in dashboard.json with the respective HTTPS origins. Use a dedicated root hostname for the map. From the repository root run the following on the deployment host.

```sh
export IMAGE=monitoring-map:$(git rev-parse --short HEAD)
docker build -t "$IMAGE" cubenet
```

Create /etc/monitoring/inventory.json with one entry per authorized observer. Replace the example ID. Keep aliases unique, using only letters, digits, underscores or hyphens.

```json
{"R1":{"host":"observer-one","id":"0123456789abcdef","region":"Region A","role":"RPC"}}
```

Prepare /etc/monitoring/web.env and /etc/monitoring/collector.env with the libpq settings from step 1. Use cube_web and cube_writer respectively. Set OBSERVERS=R1 in both files or use the same comma-separated inventory keys without spaces. Set INVENTORY=/run/inventory.json only for the collector. Give each task its own secrets directory containing pgpass and ca.pem. Set PGPASSFILE=/run/db/pgpass and PGSSLROOTCERT=/run/db/ca.pem. The image runs as UID 10001.

```sh
docker run -d --name topology-web --restart unless-stopped \
  --env-file /etc/monitoring/web.env -v /etc/monitoring/web-db:/run/db:ro \
  -p 127.0.0.1:14516:14516 "$IMAGE"

docker run --rm --name topology-collector \
  --env-file /etc/monitoring/collector.env -v /etc/monitoring/writer-db:/run/db:ro \
  -v /etc/monitoring/ssh:/home/monitor/.ssh:ro \
  -v /etc/monitoring/inventory.json:/run/inventory.json:ro "$IMAGE" python relay.py
```

Schedule the second command every minute using the immutable image reference. Prevent overlapping runs. The loopback binding assumes a local reverse proxy. Configure its private listener for Prometheus or bind the published port to a restricted private interface with network controls. A remote scraper cannot use the web host's loopback.

## 4. Connect existing monitoring

Merge the job from [prometheus.yml](prometheus.yml) into scrape_configs, replace the example target, validate the complete file and reload through the existing pipeline. For a TLS proxy, set scheme and authentication accordingly. Keep the job name cubenet. Use a single deployment per metric scope.

In Grafana configure the PostgreSQL data source for cubenet as cube_grafana with TLS verification. Replace cubenet-pg and cubenet-prom throughout the rendered [dashboard](dashboard.json) with the actual PostgreSQL and Prometheus data source UIDs. Import it into a restricted folder. Open the map link and select a measured pair for history. The map has its own time selector. The latest 100 samples table spans all retained history.

## Acceptance and rollback

- Check /api/snapshots and /metrics privately. Confirm up{job="cubenet"} is 1, time() - cubenet_snapshot_timestamp_seconds is below 180 seconds and each intended cubenet_observer_up is 1. A healthy scrape alone does not prove recent collection.
- If a probe fails, check SSH restrictions, identity, clock, API access and socket visibility. A partial snapshot includes only successful observers. Route evidence can outlive a connection. Missing latency stays empty. SRTT is the median of matched socket readings for each pair.
- Verify the graph, pair history and Grafana panels after two successful cycles. Confirm anonymous access is denied. Keep existing monitoring until this passes.
- To roll back, stop the new schedule, restore the previous image digest, proxy route, dashboard export and scrape config. Keep the database and backups intact.
