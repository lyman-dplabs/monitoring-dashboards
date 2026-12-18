CREATE TABLE IF NOT EXISTS snapshots(ts bigint PRIMARY KEY,info jsonb NOT NULL,body bytea NOT NULL);
CREATE TABLE IF NOT EXISTS latency(ts bigint REFERENCES snapshots ON DELETE CASCADE,
a text NOT NULL, b text NOT NULL, ms double precision NOT NULL,
PRIMARY KEY(a,b,ts), CHECK(a<b AND ms>=0));
CREATE INDEX IF NOT EXISTS latency_by_b ON latency(b,a,ts);
CREATE INDEX IF NOT EXISTS latency_by_time ON latency(ts);
CREATE TABLE IF NOT EXISTS attempts(ts bigint PRIMARY KEY,details jsonb NOT NULL);
