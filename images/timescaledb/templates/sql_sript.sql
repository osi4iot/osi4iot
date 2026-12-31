-- The same tables as patroni_metrics (templates/init_metrics.sql.template), for a platform without Patroni. From SECURITY
-- on it is a copy: change both.

REVOKE ALL ON DATABASE iot_data_db FROM PUBLIC;

CREATE ROLE ${SUPERADMIN_USER} WITH LOGIN PASSWORD '${SUPERADMIN_PASSWORD}' SUPERUSER;
GRANT ALL ON SCHEMA public TO ${SUPERADMIN_USER};

-- =============================================================================
-- SECURITY: lock down public schema inside iot_data_db
-- (REVOKE ON DATABASE and CREATE USER are done in post_init.sh)
-- =============================================================================

REVOKE ALL ON SCHEMA public FROM public;
REVOKE SELECT ON ALL TABLES IN SCHEMA pg_catalog FROM PUBLIC;
REVOKE SELECT ON ALL TABLES IN SCHEMA information_schema FROM PUBLIC;

-- =============================================================================
-- EXTENSIONS
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- =============================================================================
-- SCHEMAS
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS iot_data;
CREATE SCHEMA IF NOT EXISTS iot_datasource;
CREATE SCHEMA IF NOT EXISTS observability;

-- =============================================================================
-- ACCOUNTS
--
-- Every table of iot_data has the account its rows are of (account_id: that of
-- the group, platform.account of patroni_admin): what an account has can be
-- counted, taken to another cell or deleted without asking the other database.
-- Who writes a row gives it. The tables of observability are of the machines
-- and services of the platform, which are of no account.
-- =============================================================================

-- =============================================================================
-- IOT DATA — thingData hypertable
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.thingData (
    timestamp  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    account_id UUID          NOT NULL,
    group_uid  varchar(42)   NOT NULL,
    topic_uid  varchar(42)   NOT NULL,
    topic      varchar(1024) NOT NULL,
    payload    jsonb         NOT NULL,
    deleted    SMALLINT      NOT NULL
);

CREATE INDEX IF NOT EXISTS IDX_thingdata_timestamp_topic
    ON iot_data.thingData (timestamp DESC, group_uid, topic);

SELECT create_hypertable(
    'iot_data.thingData', 'timestamp',
    chunk_time_interval => INTERVAL '2 days',
    if_not_exists       => TRUE
);

-- Retention interval injected from Docker secret at runtime
SELECT add_retention_policy(
    'iot_data.thingData',
    INTERVAL '${DATA_RETENTION_INTERVAL}'
);

-- =============================================================================
-- IOT DATA — assetState table (latest state per asset, plain table)
-- =============================================================================

-- history_*: what is kept of the asset's states in iot_data.asset_state_history
-- (set in admin_api, Edit asset; both off by default): a row at every change of
-- its status; a copy of the whole state at most every history_snapshot_minutes
-- (0 none), taken when the state is written. history_last_snapshot: when the
-- last copy was taken (pipelines). history_geolocation: a row at each position
-- kept (cause 'geolocation'), of the asset and of its subassets: set on a root
-- asset for its whole fleet (docs/grafo_assets.md).
CREATE TABLE IF NOT EXISTS iot_data.assetState (
    account_id               UUID        NOT NULL,
    group_uid                varchar(42) NOT NULL,
    asset_uid                varchar(42) NOT NULL,
    state                    jsonb       NOT NULL,
    last_updated             TIMESTAMPTZ,
    history_status_changes   BOOLEAN     NOT NULL DEFAULT false,
    history_snapshot_minutes INTEGER     NOT NULL DEFAULT 0,
    history_last_snapshot    TIMESTAMPTZ,
    history_geolocation      BOOLEAN     NOT NULL DEFAULT false,
    CONSTRAINT assetstate_pkey PRIMARY KEY (group_uid, asset_uid)
);

-- =============================================================================
-- IOT DATA — asset_state_history hypertable (history of the asset states)
--
-- Written by pipelines in the same transaction as the state (iotdb/assetState.go),
-- only for the assets whose history is on: cause 'status_change' (status and
-- previous_status) or 'snapshot' (a copy); state is the whole state then;
-- writer, "<digital twin uid>/<node uid>". The ground of the indicators of
-- availability, MTBF/MTTR and time in each status. Kept 2 years, as the
-- histories of alarms and approvals.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.asset_state_history (
    time            TIMESTAMPTZ  NOT NULL,
    account_id      UUID         NOT NULL,
    group_uid       VARCHAR(42)  NOT NULL,
    asset_uid       VARCHAR(42)  NOT NULL,
    cause           VARCHAR(16)  NOT NULL,
    status          VARCHAR(64)  NOT NULL DEFAULT '',
    previous_status VARCHAR(64)  NOT NULL DEFAULT '',
    writer          VARCHAR(190) NOT NULL DEFAULT '',
    state           JSONB
);

SELECT create_hypertable(
    'iot_data.asset_state_history', 'time',
    chunk_time_interval => INTERVAL '30 days',
    if_not_exists       => TRUE
);

CREATE INDEX IF NOT EXISTS idx_asset_state_history_asset
    ON iot_data.asset_state_history (group_uid, asset_uid, time DESC);

SELECT add_retention_policy(
    'iot_data.asset_state_history',
    drop_after    => INTERVAL '730 days',
    if_not_exists => TRUE
);

-- =============================================================================
-- IOT DATA — llm_usage hypertable (LLM usage of the organizations)
--
-- One row per operation that called an organization's LLM provider (an AI
-- agent prompt with all its tool iterations, a translation, a
-- transcription, a speech synthesis). Written by admin_api with the
-- batches pipelines sends; read by the org admin "AI usage" page.
-- Kept 730 days (2 years, so a month can be compared with the same month
-- of the previous year): LLM_USAGE_RETENTION_DAYS in
-- admin_api/src/components/llmUsage/llmUsageDAL.ts must say the same.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.llm_usage (
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    account_id        UUID         NOT NULL,
    org_id            UUID         NOT NULL,
    group_id          UUID,
    digital_twin_id   UUID,
    digital_twin_uid  VARCHAR(40)  NOT NULL DEFAULT '',
    node_uid          VARCHAR(40)  NOT NULL DEFAULT '',
    node_name         VARCHAR(190) NOT NULL DEFAULT '',
    node_type         VARCHAR(40)  NOT NULL DEFAULT '',
    user_name         VARCHAR(190) NOT NULL DEFAULT '',
    source            VARCHAR(20)  NOT NULL,
    provider_type     VARCHAR(30)  NOT NULL DEFAULT '',
    provider_host     VARCHAR(255) NOT NULL DEFAULT '',
    model             VARCHAR(255) NOT NULL DEFAULT '',
    requests          INTEGER      NOT NULL DEFAULT 1,
    input_tokens      BIGINT       NOT NULL DEFAULT 0,
    output_tokens     BIGINT       NOT NULL DEFAULT 0,
    cache_read_tokens BIGINT       NOT NULL DEFAULT 0,
    reasoning_tokens  BIGINT       NOT NULL DEFAULT 0,
    audio_seconds     REAL         NOT NULL DEFAULT 0,
    characters        INTEGER      NOT NULL DEFAULT 0
);

-- Chunks of a week: the retention policy drops whole chunks
SELECT create_hypertable(
    'iot_data.llm_usage', 'created_at',
    chunk_time_interval => INTERVAL '7 days',
    if_not_exists       => TRUE
);

CREATE INDEX IF NOT EXISTS idx_llm_usage_org_created
    ON iot_data.llm_usage (org_id, created_at DESC);

SELECT add_retention_policy(
    'iot_data.llm_usage',
    drop_after    => INTERVAL '730 days',
    if_not_exists => TRUE
);

-- =============================================================================
-- IOT DATA — llm_usage_monthly continuous aggregate (long-term trend)
--
-- Monthly totals (UTC months) by organization, source, provider and model:
-- a few rows per organization and month, kept 5 years
-- (LLM_USAGE_TREND_RETENTION_YEARS in llmUsageDAL.ts). Recent months are
-- completed with the rows not yet materialized (materialized_only = false).
-- The policy materializes the last 3 months every hour, always within the
-- rows' retention, so what is already aggregated is never recomputed from
-- deleted rows. Created WITH NO DATA: there is nothing to aggregate yet.
-- =============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS iot_data.llm_usage_monthly
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT
    time_bucket(INTERVAL '1 month', created_at) AS month,
    account_id,
    org_id,
    source,
    provider_type,
    provider_host,
    model,
    COUNT(*)               AS operations,
    SUM(requests)          AS requests,
    SUM(input_tokens)      AS input_tokens,
    SUM(output_tokens)     AS output_tokens,
    SUM(cache_read_tokens) AS cache_read_tokens,
    SUM(reasoning_tokens)  AS reasoning_tokens,
    SUM(audio_seconds)     AS audio_seconds,
    SUM(characters)        AS characters
FROM iot_data.llm_usage
GROUP BY 1, 2, 3, 4, 5, 6, 7
WITH NO DATA;

SELECT add_continuous_aggregate_policy(
    'iot_data.llm_usage_monthly',
    start_offset      => INTERVAL '3 months',
    end_offset        => INTERVAL '1 hour',
    schedule_interval => INTERVAL '1 hour',
    if_not_exists     => TRUE
);

SELECT add_retention_policy(
    'iot_data.llm_usage_monthly',
    drop_after    => INTERVAL '5 years',
    if_not_exists => TRUE
);

-- =============================================================================
-- IOT DATA — alarm hypertable (history of the Alarm nodes)
--
-- One row per event of an Alarm node of any digital twin (raised,
-- escalated, deescalated, reactivated, cleared, latched, acknowledged,
-- reset, shelved, unshelved), also those not sent on while shelved
-- (shelved = true). Written by pipelines (iotdb/history.go), never updated;
-- read by admin_api (group "Alarm history"). An occurrence of an alarm is
-- node_uid + alarm_key + raised_at. trigger_payload is a copy of the message
-- that caused the event (at most 16 kB): the measurements of thingData may
-- be deleted sooner. Kept 2 years.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.alarm (
    time                     TIMESTAMPTZ   NOT NULL,
    event_id                 UUID          NOT NULL,
    account_id               UUID          NOT NULL,
    org_id                   UUID          NOT NULL,
    group_id                 UUID          NOT NULL,
    group_uid                VARCHAR(42)   NOT NULL DEFAULT '',
    asset_id                 UUID,
    asset_uid                VARCHAR(42)   NOT NULL DEFAULT '',
    asset_description        VARCHAR(190)  NOT NULL DEFAULT '',
    digital_twin_id          UUID,
    digital_twin_uid         VARCHAR(40)   NOT NULL DEFAULT '',
    digital_twin_description VARCHAR(190)  NOT NULL DEFAULT '',
    node_uid                 VARCHAR(40)   NOT NULL,
    node_name                VARCHAR(190)  NOT NULL DEFAULT '',
    alarm_name               VARCHAR(190)  NOT NULL DEFAULT '',
    alarm_key                VARCHAR(255)  NOT NULL DEFAULT '',
    event                    VARCHAR(20)   NOT NULL,
    level                    VARCHAR(10)   NOT NULL DEFAULT '',
    state                    VARCHAR(20)   NOT NULL DEFAULT '',
    shelved                  BOOLEAN       NOT NULL DEFAULT FALSE,
    raised_at                TIMESTAMPTZ,
    value                    JSONB,
    threshold                VARCHAR(255)  NOT NULL DEFAULT '',
    property                 VARCHAR(255)  NOT NULL DEFAULT '',
    condition                VARCHAR(10)   NOT NULL DEFAULT '',
    units                    VARCHAR(40)   NOT NULL DEFAULT '',
    description              TEXT          NOT NULL DEFAULT '',
    ack_by                   VARCHAR(190)  NOT NULL DEFAULT '',
    ack_at                   TIMESTAMPTZ,
    user_name                VARCHAR(190)  NOT NULL DEFAULT '',
    message                  TEXT          NOT NULL DEFAULT '',
    config                   JSONB,
    event_data               JSONB,
    trigger_topic            VARCHAR(1024) NOT NULL DEFAULT '',
    trigger_payload          JSONB
);

-- Chunks of a month: few rows (only the changes of the alarms)
SELECT create_hypertable(
    'iot_data.alarm', 'time',
    chunk_time_interval => INTERVAL '30 days',
    if_not_exists       => TRUE
);

-- A retried batch does not insert an event twice
CREATE UNIQUE INDEX IF NOT EXISTS idx_alarm_event_id ON iot_data.alarm (event_id, time);
CREATE INDEX IF NOT EXISTS idx_alarm_group_time ON iot_data.alarm (group_id, time DESC);
CREATE INDEX IF NOT EXISTS idx_alarm_occurrence ON iot_data.alarm (node_uid, alarm_key, raised_at);

SELECT add_retention_policy(
    'iot_data.alarm',
    drop_after    => INTERVAL '730 days',
    if_not_exists => TRUE
);

-- =============================================================================
-- IOT DATA — approval hypertable (history of the Approval nodes)
--
-- One row per event of an Approval node: "requested" (with the message
-- that waits, in trigger_payload) and its end: "approved", "rejected" or
-- "expired" (decided_by, via, comment, wait_seconds). request_id joins
-- them. Written by pipelines, never updated; read by admin_api (group
-- "Approval history"). Kept 2 years.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.approval (
    time                     TIMESTAMPTZ   NOT NULL,
    event_id                 UUID          NOT NULL,
    account_id               UUID          NOT NULL,
    org_id                   UUID          NOT NULL,
    group_id                 UUID          NOT NULL,
    group_uid                VARCHAR(42)   NOT NULL DEFAULT '',
    asset_id                 UUID,
    asset_uid                VARCHAR(42)   NOT NULL DEFAULT '',
    asset_description        VARCHAR(190)  NOT NULL DEFAULT '',
    digital_twin_id          UUID,
    digital_twin_uid         VARCHAR(40)   NOT NULL DEFAULT '',
    digital_twin_description VARCHAR(190)  NOT NULL DEFAULT '',
    node_uid                 VARCHAR(40)   NOT NULL,
    node_name                VARCHAR(190)  NOT NULL DEFAULT '',
    request_id               VARCHAR(40)   NOT NULL,
    event                    VARCHAR(20)   NOT NULL,
    title                    TEXT          NOT NULL DEFAULT '',
    detail                   TEXT          NOT NULL DEFAULT '',
    channel                  VARCHAR(20)   NOT NULL DEFAULT '',
    requested_at             TIMESTAMPTZ   NOT NULL,
    expires_at               TIMESTAMPTZ,
    decided_at               TIMESTAMPTZ,
    decided_by               VARCHAR(190)  NOT NULL DEFAULT '',
    via                      VARCHAR(20)   NOT NULL DEFAULT '',
    comment                  TEXT          NOT NULL DEFAULT '',
    wait_seconds             DOUBLE PRECISION,
    trigger_topic            VARCHAR(1024) NOT NULL DEFAULT '',
    trigger_payload          JSONB
);

SELECT create_hypertable(
    'iot_data.approval', 'time',
    chunk_time_interval => INTERVAL '30 days',
    if_not_exists       => TRUE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_approval_event_id ON iot_data.approval (event_id, time);
CREATE INDEX IF NOT EXISTS idx_approval_group_time ON iot_data.approval (group_id, time DESC);
CREATE INDEX IF NOT EXISTS idx_approval_request ON iot_data.approval (request_id);

SELECT add_retention_policy(
    'iot_data.approval',
    drop_after    => INTERVAL '730 days',
    if_not_exists => TRUE
);

-- =============================================================================
-- IOT DATA — action_run hypertable (what is launched in the digital twins)
--
-- One row per event of an Action node: "started" and its end ("done" or
-- "failed", with error and seconds), joined by run_id; "queued", "skipped"
-- (it was already running) and "refused" (by the role or the parameters).
-- Written by pipelines, never updated; read by admin_api (the Actions list
-- of the Pipeline panel). Kept 90 days.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.action_run (
    time                     TIMESTAMPTZ   NOT NULL,
    event_id                 UUID          NOT NULL,
    account_id               UUID          NOT NULL,
    org_id                   UUID          NOT NULL,
    group_id                 UUID          NOT NULL,
    group_uid                VARCHAR(42)   NOT NULL DEFAULT '',
    asset_id                 UUID,
    asset_uid                VARCHAR(42)   NOT NULL DEFAULT '',
    asset_description        VARCHAR(190)  NOT NULL DEFAULT '',
    digital_twin_id          UUID,
    digital_twin_uid         VARCHAR(40)   NOT NULL DEFAULT '',
    digital_twin_description VARCHAR(190)  NOT NULL DEFAULT '',
    node_uid                 VARCHAR(40)   NOT NULL,
    node_name                VARCHAR(190)  NOT NULL DEFAULT '',
    run_id                   VARCHAR(40)   NOT NULL DEFAULT '',
    action                   VARCHAR(60)   NOT NULL,
    event                    VARCHAR(20)   NOT NULL,
    launched_by              VARCHAR(190)  NOT NULL DEFAULT '',
    via                      VARCHAR(20)   NOT NULL DEFAULT '',
    approved_by              VARCHAR(190)  NOT NULL DEFAULT '',
    parameters               JSONB,
    error                    TEXT          NOT NULL DEFAULT '',
    started_at               TIMESTAMPTZ,
    seconds                  DOUBLE PRECISION
);

SELECT create_hypertable(
    'iot_data.action_run', 'time',
    chunk_time_interval => INTERVAL '7 days',
    if_not_exists       => TRUE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_action_run_event_id ON iot_data.action_run (event_id, time);
CREATE INDEX IF NOT EXISTS idx_action_run_twin_time ON iot_data.action_run (digital_twin_id, time DESC);

SELECT add_retention_policy(
    'iot_data.action_run',
    drop_after    => INTERVAL '90 days',
    if_not_exists => TRUE
);

-- =============================================================================
-- IOT DATA — fem_runner_usage hypertable (FEM and CFD jobs of the organizations)
--
-- One row per job of fem_runner when it ends, by admin_api
-- (components/femJob/femJobDAL.ts); read by the "FEM usage" panel. Kept 2 years.
-- =============================================================================

CREATE TABLE IF NOT EXISTS iot_data.fem_runner_usage (
    time            TIMESTAMPTZ      NOT NULL,
    job_id          VARCHAR(64)      NOT NULL,
    kind            VARCHAR(20)      NOT NULL,
    status          VARCHAR(20)      NOT NULL,
    account_id      UUID             NOT NULL,
    org_id          UUID             NOT NULL,
    group_id        UUID             NOT NULL,
    asset_id        UUID,
    digital_twin_id UUID,
    source          VARCHAR(20)      NOT NULL DEFAULT '',
    node_uid        VARCHAR(40)      NOT NULL DEFAULT '',
    user_name       VARCHAR(190)     NOT NULL DEFAULT '',
    pool            VARCHAR(40)      NOT NULL DEFAULT '',
    replica         VARCHAR(190)     NOT NULL DEFAULT '',
    attempts        INTEGER          NOT NULL DEFAULT 1,
    cpu_seconds     DOUBLE PRECISION NOT NULL DEFAULT 0,
    wall_seconds    DOUBLE PRECISION NOT NULL DEFAULT 0,
    peak_memory_mb  INTEGER          NOT NULL DEFAULT 0,
    result_bytes    BIGINT           NOT NULL DEFAULT 0
);

SELECT create_hypertable(
    'iot_data.fem_runner_usage', 'time',
    chunk_time_interval => INTERVAL '30 days',
    if_not_exists       => TRUE
);

CREATE INDEX IF NOT EXISTS idx_fem_runner_usage_org
    ON iot_data.fem_runner_usage (org_id, time DESC);

SELECT add_retention_policy(
    'iot_data.fem_runner_usage',
    drop_after    => INTERVAL '730 days',
    if_not_exists => TRUE
);

-- =============================================================================
-- OBSERVABILITY — log_entries hypertable
-- =============================================================================

CREATE TABLE IF NOT EXISTS observability.log_entries (
    time     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    service  TEXT        NOT NULL DEFAULT 'unknown',
    replica  INT         NOT NULL DEFAULT 0,
    level    TEXT        NOT NULL DEFAULT 'info',
    message  TEXT,
    node     TEXT,
    stack    TEXT,
    trace_id TEXT,
    metadata JSONB DEFAULT '{}'
);

SELECT create_hypertable(
    'observability.log_entries', 'time',
    chunk_time_interval => INTERVAL '1 day',
    if_not_exists       => TRUE
);

CREATE INDEX IF NOT EXISTS idx_log_service_time
    ON observability.log_entries (service, time DESC);

CREATE INDEX IF NOT EXISTS idx_log_level_time
    ON observability.log_entries (level, time DESC);

CREATE INDEX IF NOT EXISTS idx_log_trace_id
    ON observability.log_entries (trace_id)
    WHERE trace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_log_metadata
    ON observability.log_entries USING GIN (metadata);

CREATE INDEX IF NOT EXISTS idx_log_message_fts
    ON observability.log_entries USING GIN (
        to_tsvector('english', COALESCE(message, ''))
    );

CREATE INDEX IF NOT EXISTS idx_log_message_trgm
    ON observability.log_entries USING GIN (message gin_trgm_ops);

ALTER TABLE observability.log_entries SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'service, level',
    timescaledb.compress_orderby   = 'time DESC'
);

SELECT add_compression_policy(
    'observability.log_entries',
    compress_after => INTERVAL '1 day',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.log_entries',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- OBSERVABILITY — host_metrics hypertable
-- Collects CPU, RAM, Network, Disk, Docker daemon state from Vector
-- =============================================================================

CREATE TABLE IF NOT EXISTS observability.host_metrics (
    time       TIMESTAMPTZ NOT NULL,

    -- Host / node identity
    node_id    TEXT NOT NULL,
    node_name  TEXT NOT NULL,
    hostname   TEXT,

    -- CPU
    cpu_cores            INTEGER,
    cpu_usage_percent    DOUBLE PRECISION,
    cpu_load1            DOUBLE PRECISION,
    cpu_load5            DOUBLE PRECISION,
    cpu_load15           DOUBLE PRECISION,

    -- Memory
    memory_total_bytes     BIGINT,
    memory_used_bytes      BIGINT,
    memory_available_bytes BIGINT,
    memory_usage_percent   DOUBLE PRECISION,

    -- Swap
    swap_total_bytes BIGINT,
    swap_used_bytes  BIGINT,

    -- Root filesystem
    rootfs_total_bytes     BIGINT,
    rootfs_used_bytes      BIGINT,
    rootfs_available_bytes BIGINT,
    rootfs_usage_percent   DOUBLE PRECISION,

    -- Network
    network_rx_bytes_total  BIGINT,
    network_tx_bytes_total  BIGINT,
    network_rx_errors_total BIGINT,
    network_tx_errors_total BIGINT,

    -- Docker / Swarm daemon state
    docker_containers_running INTEGER,
    docker_containers_paused  INTEGER,
    docker_containers_stopped INTEGER,
    docker_images_count       INTEGER,

    PRIMARY KEY (time, node_id)
);

SELECT create_hypertable(
'observability.host_metrics', 'time',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_host_metrics_node_time
    ON observability.host_metrics (node_id, time DESC);

CREATE INDEX IF NOT EXISTS idx_host_metrics_node_name_time
    ON observability.host_metrics (node_name, time DESC);

ALTER TABLE observability.host_metrics SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'node_id, node_name',
    timescaledb.compress_orderby   = 'time DESC'
);

SELECT add_compression_policy(
    'observability.host_metrics',
    compress_after => INTERVAL '1 day',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.host_metrics',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- OBSERVABILITY — host_node_state (upsert via view + INSTEAD OF trigger)
--
-- Vector's postgres sink only does plain INSERTs. To get upsert semantics
-- we expose a VIEW (host_node_state) as the sink target and put an
-- INSTEAD OF INSERT trigger on it that forwards to the real table
-- (host_node_state_data) with ON CONFLICT DO UPDATE.
--
-- A plain table rule (DO INSTEAD) causes infinite recursion in PostgreSQL
-- because the rule rewrites the INSERT before it reaches the table, including
-- the INSERT generated by the rule itself. An INSTEAD OF trigger on a view
-- does not recurse because the INSERT inside the trigger targets the
-- underlying table, not the view.
-- =============================================================================

-- Real storage table — never written to directly by Vector
CREATE TABLE IF NOT EXISTS observability.host_node_state_data (
    node_id      TEXT        NOT NULL,
    node_name    TEXT        NOT NULL,
    hostname     TEXT,
    swarm_role   TEXT,            -- manager | worker
    availability TEXT,            -- active | drain | pause
    state        TEXT,            -- ready | down | disconnected
    labels       JSONB,
    last_seen    TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT host_node_state_data_pkey PRIMARY KEY (node_id)
);

CREATE INDEX IF NOT EXISTS idx_host_node_state_role
    ON observability.host_node_state_data (swarm_role);

CREATE INDEX IF NOT EXISTS idx_host_node_state_availability
    ON observability.host_node_state_data (availability);

CREATE INDEX IF NOT EXISTS idx_host_node_state_state
    ON observability.host_node_state_data (state);

-- View — this is the target Vector writes to
CREATE OR REPLACE VIEW observability.host_node_state AS
    SELECT * FROM observability.host_node_state_data;

-- INSTEAD OF INSERT trigger: no recursion because the INSERT inside
-- the function targets host_node_state_data, not the view
CREATE OR REPLACE FUNCTION observability.upsert_host_node_state()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO observability.host_node_state_data
        (node_id, node_name, hostname, swarm_role, availability, state, labels, last_seen)
    VALUES
        (NEW.node_id, NEW.node_name, NEW.hostname,
         NEW.swarm_role, NEW.availability, NEW.state, NEW.labels, NOW())
    ON CONFLICT (node_id) DO UPDATE SET
        node_name    = EXCLUDED.node_name,
        hostname     = EXCLUDED.hostname,
        swarm_role   = EXCLUDED.swarm_role,
        availability = EXCLUDED.availability,
        state        = EXCLUDED.state,
        labels       = EXCLUDED.labels,
        last_seen    = NOW();
    RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER trg_upsert_host_node_state
    INSTEAD OF INSERT ON observability.host_node_state
    FOR EACH ROW EXECUTE FUNCTION observability.upsert_host_node_state();


-- =============================================================================
-- OBSERVABILITY — container_metrics hypertable
-- Collects CPU, RAM, Network, Block I/O per container from Vector
-- =============================================================================

CREATE TABLE IF NOT EXISTS observability.container_metrics (
    time TIMESTAMPTZ NOT NULL,

    -- Docker / Swarm identity
    container_id   TEXT    NOT NULL,
    container_name TEXT,
    image          TEXT,
    node_id        TEXT    NOT NULL,
    node_name      TEXT,
    stack          TEXT    NOT NULL DEFAULT 'osi4iot',
    service        TEXT    NOT NULL DEFAULT '',
    task_id        TEXT,
    task_name      TEXT,
    replica_slot   INTEGER,

    -- Container state
    state         TEXT,    -- running | exited | paused
    status        TEXT,
    restart_count INTEGER,
    pids          INTEGER,

    -- CPU
    cpu_cores                            DOUBLE PRECISION,
    cpu_usage_percent                    DOUBLE PRECISION,
    cpu_limit_cores                      DOUBLE PRECISION,
    cpu_throttled_periods_total          BIGINT,
    cpu_throttled_time_nanoseconds_total BIGINT,

    -- Memory
    memory_usage_bytes       BIGINT,
    memory_working_set_bytes BIGINT,
    memory_limit_bytes       BIGINT,
    memory_cache_bytes       BIGINT,
    memory_rss_bytes         BIGINT,
    memory_usage_percent     DOUBLE PRECISION,

    -- Network (aggregated per container)
    network_rx_bytes_total   BIGINT,
    network_tx_bytes_total   BIGINT,
    network_rx_packets_total BIGINT,
    network_tx_packets_total BIGINT,
    network_rx_errors_total  BIGINT,
    network_tx_errors_total  BIGINT,

    -- Block I/O
    block_read_bytes_total  BIGINT,
    block_write_bytes_total BIGINT,
    block_read_ops_total    BIGINT,
    block_write_ops_total   BIGINT,

    PRIMARY KEY (time, container_id)
);

SELECT create_hypertable(
    'observability.container_metrics', 'time',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_container_metrics_service_time
    ON observability.container_metrics (stack, service, time DESC);

CREATE INDEX IF NOT EXISTS idx_container_metrics_task_time
    ON observability.container_metrics (task_id, time DESC);

CREATE INDEX IF NOT EXISTS idx_container_metrics_container_time
    ON observability.container_metrics (container_id, time DESC);

CREATE INDEX IF NOT EXISTS idx_container_metrics_node_time
    ON observability.container_metrics (node_id, time DESC);

ALTER TABLE observability.container_metrics SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'stack, service',
    timescaledb.compress_orderby   = 'time DESC'
);

SELECT add_compression_policy(
    'observability.container_metrics',
    compress_after => INTERVAL '1 day',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.container_metrics',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- OBSERVABILITY — volume_metrics hypertable
-- Disk usage of Docker volumes collected from Vector
-- =============================================================================
CREATE TABLE IF NOT EXISTS observability.volume_metrics (
    time TIMESTAMPTZ NOT NULL,

    -- Docker / Swarm identity
    container_id   TEXT    NOT NULL,
    container_name TEXT,
    node_id        TEXT    NOT NULL,
    node_name      TEXT,
    stack          TEXT    NOT NULL DEFAULT 'osi4iot',
    service        TEXT    NOT NULL DEFAULT '',
    task_id        TEXT,
    task_name      TEXT,
    replica_slot   INTEGER,

    -- Volume / mount metadata
    volume_name       TEXT,
    mount_type        TEXT,   -- volume | bind | tmpfs | npipe
    mount_source      TEXT,
    mount_destination TEXT    NOT NULL,
    driver            TEXT,   -- local | rexray | efs | etc.

    -- Volume usage
    used_bytes      BIGINT,
    available_bytes BIGINT,
    total_bytes     BIGINT,
    usage_percent   DOUBLE PRECISION,

    -- Flags
    read_only   BOOLEAN,
    propagation TEXT,

    PRIMARY KEY (time, container_id, mount_destination)
);

SELECT create_hypertable(
    'observability.volume_metrics', 'time',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_volumes_service_time
    ON observability.volume_metrics (stack, service, time DESC);

CREATE INDEX IF NOT EXISTS idx_volumes_volume_time
    ON observability.volume_metrics (volume_name, time DESC);

CREATE INDEX IF NOT EXISTS idx_volumes_container_time
    ON observability.volume_metrics (container_id, time DESC);

CREATE INDEX IF NOT EXISTS idx_volumes_node_time
    ON observability.volume_metrics (node_id, time DESC);

ALTER TABLE observability.volume_metrics SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'stack, service',
    timescaledb.compress_orderby   = 'time DESC'
);

SELECT add_compression_policy(
    'observability.volume_metrics',
    compress_after => INTERVAL '1 day',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.volume_metrics',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- WAL ARCHIVER HEALTH — observability.wal_archiver_metrics
--
-- Answers "is WAL recycling blocked?". PostgreSQL cannot reuse a WAL
-- segment until archive_command has taken it and no replication slot
-- still needs it; while either is stuck, pg_wal grows until the volume
-- is full and the database stops. No setting prevents that — discarding
-- un-archived WAL would silently invalidate the backups — so the only
-- defence is noticing early, and the gap between "archiving started
-- failing" and "disk full" is hours or days.
--
-- ONE ROW PER CLUSTER. patroni_admin and patroni_metrics have separate
-- archives and fail independently; metrics ingests continuously, makes
-- far more WAL, and will usually break first. The cluster is part of
-- the primary key precisely so the two can never be averaged together.
--
-- What to alert on, in order of usefulness:
--   failed_count increasing  -> archive_command is failing right now
--   ready_files climbing     -> the backlog; 0 or 1 when healthy
--   inactive_slots > 0       -> a slot is holding WAL, different fix
-- =============================================================================

CREATE TABLE IF NOT EXISTS observability.wal_archiver_metrics (
    time    TIMESTAMPTZ NOT NULL,
    cluster TEXT        NOT NULL,   -- admin | metrics

    archive_mode TEXT,              -- on | always | off

    -- Archiver state. failed_count is cumulative since the last stats
    -- reset, so what matters is the delta between rows.
    failed_count                BIGINT,
    last_failed_wal             TEXT,
    last_archived_wal           TEXT,
    seconds_since_last_archive  BIGINT,

    -- Backlog and size of pg_wal.
    ready_files BIGINT,
    wal_files   BIGINT,
    wal_bytes   BIGINT,

    -- The other reason recycling stalls.
    inactive_slots      BIGINT,
    slot_retained_bytes BIGINT,

    PRIMARY KEY (time, cluster)
);

SELECT create_hypertable(
    'observability.wal_archiver_metrics', 'time',
    if_not_exists => TRUE
);

CREATE INDEX IF NOT EXISTS idx_wal_archiver_cluster_time
    ON observability.wal_archiver_metrics (cluster, time DESC);

ALTER TABLE observability.wal_archiver_metrics SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'cluster',
    timescaledb.compress_orderby   = 'time DESC'
);

SELECT add_compression_policy(
    'observability.wal_archiver_metrics',
    compress_after => INTERVAL '1 day',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.wal_archiver_metrics',
    drop_after    => INTERVAL '30 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- CONTINUOUS AGGREGATES — observability
-- Requires TimescaleDB 2.x
--
-- Buckets:
--   host_metrics      -> 1 minute  (host_metrics_1m)
--   container_metrics -> 1 minute  (container_metrics_1m)
--   volume_metrics    -> 5 minutes (volume_metrics_5m)
--
-- Each view includes:
--   - Continuous aggregate policy (refresh every bucket interval)
--   - Compression policy          (compress_after > start_offset)
--   - Retention policy            (drop after 7 days)
-- =============================================================================

-- =============================================================================
-- 1. HOST METRICS — 1 minute
-- =============================================================================

CREATE MATERIALIZED VIEW observability.host_metrics_1m
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('1 minute', time) AS bucket,
    node_id,
    node_name,

    -- Identity
    last(hostname, time)                        AS hostname,

    -- CPU
    last(cpu_cores, time)                       AS cpu_cores,
    avg(cpu_usage_percent)                      AS cpu_usage_percent_avg,
    max(cpu_usage_percent)                      AS cpu_usage_percent_max,
    avg(cpu_load1)                              AS cpu_load1_avg,
    avg(cpu_load5)                              AS cpu_load5_avg,
    avg(cpu_load15)                             AS cpu_load15_avg,

    -- Memory
    last(memory_total_bytes, time)              AS memory_total_bytes,
    avg(memory_used_bytes)                      AS memory_used_bytes_avg,
    max(memory_used_bytes)                      AS memory_used_bytes_max,
    avg(memory_available_bytes)                 AS memory_available_bytes_avg,
    avg(memory_usage_percent)                   AS memory_usage_percent_avg,
    max(memory_usage_percent)                   AS memory_usage_percent_max,

    -- Swap
    last(swap_total_bytes, time)                AS swap_total_bytes,
    avg(swap_used_bytes)                        AS swap_used_bytes_avg,
    max(swap_used_bytes)                        AS swap_used_bytes_max,

    -- Root filesystem
    last(rootfs_total_bytes, time)              AS rootfs_total_bytes,
    avg(rootfs_used_bytes)                      AS rootfs_used_bytes_avg,
    avg(rootfs_available_bytes)                 AS rootfs_available_bytes_avg,
    avg(rootfs_usage_percent)                   AS rootfs_usage_percent_avg,
    max(rootfs_usage_percent)                   AS rootfs_usage_percent_max,

    -- Network (cumulative counters — last() preserves the latest value)
    last(network_rx_bytes_total, time)          AS network_rx_bytes_total,
    last(network_tx_bytes_total, time)          AS network_tx_bytes_total,
    last(network_rx_errors_total, time)         AS network_rx_errors_total,
    last(network_tx_errors_total, time)         AS network_tx_errors_total,

    -- Docker daemon state
    avg(docker_containers_running)              AS docker_containers_running_avg,
    max(docker_containers_running)              AS docker_containers_running_max,
    last(docker_containers_paused, time)        AS docker_containers_paused,
    last(docker_containers_stopped, time)       AS docker_containers_stopped,
    last(docker_images_count, time)             AS docker_images_count

FROM observability.host_metrics
GROUP BY bucket, node_id, node_name
WITH NO DATA;

ALTER MATERIALIZED VIEW observability.host_metrics_1m
    SET (timescaledb.materialized_only = false);

SELECT add_continuous_aggregate_policy(
    'observability.host_metrics_1m',
    start_offset      => INTERVAL '10 minutes',
    end_offset        => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute',
    if_not_exists     => TRUE
);

ALTER MATERIALIZED VIEW observability.host_metrics_1m SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'node_id, node_name',
    timescaledb.compress_orderby   = 'bucket DESC'
);

SELECT add_compression_policy(
    'observability.host_metrics_1m',
    compress_after => INTERVAL '1 hour',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.host_metrics_1m',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- 2. CONTAINER METRICS — 1 minute
-- =============================================================================

CREATE MATERIALIZED VIEW observability.container_metrics_1m
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('1 minute', time) AS bucket,
    container_id,

    -- Docker / Swarm identity (static values within the bucket)
    last(container_name, time)  AS container_name,
    last(image, time)           AS image,
    last(node_id, time)         AS node_id,
    last(node_name, time)       AS node_name,
    last(stack, time)           AS stack,
    last(service, time)         AS service,
    last(task_id, time)         AS task_id,
    last(task_name, time)       AS task_name,
    last(replica_slot, time)    AS replica_slot,

    -- State
    last(state, time)           AS state,
last(status, time)          AS status,
    max(restart_count)          AS restart_count_max,
    avg(pids)                   AS pids_avg,
    max(pids)                   AS pids_max,

    -- CPU
    last(cpu_cores, time)                                   AS cpu_cores,
    avg(cpu_usage_percent)                                  AS cpu_usage_percent_avg,
    max(cpu_usage_percent)                                  AS cpu_usage_percent_max,
    last(cpu_limit_cores, time)                             AS cpu_limit_cores,
    last(cpu_throttled_periods_total, time)                 AS cpu_throttled_periods_total,
    last(cpu_throttled_time_nanoseconds_total, time)        AS cpu_throttled_time_nanoseconds_total,

    -- Memory
    avg(memory_usage_bytes)                                 AS memory_usage_bytes_avg,
    max(memory_usage_bytes)                                 AS memory_usage_bytes_max,
    avg(memory_working_set_bytes)                           AS memory_working_set_bytes_avg,
    max(memory_working_set_bytes)                           AS memory_working_set_bytes_max,
    last(memory_limit_bytes, time)                          AS memory_limit_bytes,
    avg(memory_cache_bytes)                                 AS memory_cache_bytes_avg,
    avg(memory_rss_bytes)                                   AS memory_rss_bytes_avg,
    avg(memory_usage_percent)                               AS memory_usage_percent_avg,
    max(memory_usage_percent)                               AS memory_usage_percent_max,

    -- Network (cumulative counters — last() preserves the latest value)
    last(network_rx_bytes_total, time)                      AS network_rx_bytes_total,
    last(network_tx_bytes_total, time)                      AS network_tx_bytes_total,
    last(network_rx_packets_total, time)                    AS network_rx_packets_total,
    last(network_tx_packets_total, time)                    AS network_tx_packets_total,
    last(network_rx_errors_total, time)                     AS network_rx_errors_total,
    last(network_tx_errors_total, time)                     AS network_tx_errors_total,

    -- Block I/O (cumulative counters — last() preserves the latest value)
    last(block_read_bytes_total, time)                      AS block_read_bytes_total,
    last(block_write_bytes_total, time)                     AS block_write_bytes_total,
    last(block_read_ops_total, time)                        AS block_read_ops_total,
    last(block_write_ops_total, time)                       AS block_write_ops_total

FROM observability.container_metrics
GROUP BY bucket, container_id
WITH NO DATA;

-- Real-time data included for the non-yet-materialized tail period
ALTER MATERIALIZED VIEW observability.container_metrics_1m
    SET (timescaledb.materialized_only = false);

-- Refresh every minute; keep a 10-minute look-back window to handle late data
SELECT add_continuous_aggregate_policy(
    'observability.container_metrics_1m',
    start_offset      => INTERVAL '10 minutes',
    end_offset        => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute',
    if_not_exists     => TRUE
);

-- Compress chunks older than 1 hour
-- (must be > start_offset to avoid conflicts with the refresh policy)
-- node_name is nullable; use container_id as the sole segment key
ALTER MATERIALIZED VIEW observability.container_metrics_1m SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'container_id',
    timescaledb.compress_orderby   = 'bucket DESC'
);

SELECT add_compression_policy(
    'observability.container_metrics_1m',
    compress_after => INTERVAL '1 hour',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.container_metrics_1m',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);


-- =============================================================================
-- 3. VOLUME METRICS — 5 minutes
-- =============================================================================

CREATE MATERIALIZED VIEW observability.volume_metrics_5m
WITH (timescaledb.continuous) AS
SELECT
    time_bucket('5 minutes', time) AS bucket,
    container_id,
    mount_destination,

    -- Identity (static values within the bucket)
    last(container_name, time)  AS container_name,
    last(node_id, time)         AS node_id,
    last(node_name, time)       AS node_name,
    last(stack, time)           AS stack,
    last(service, time)         AS service,
    last(task_id, time)         AS task_id,
    last(task_name, time)       AS task_name,
    last(replica_slot, time)    AS replica_slot,

    -- Volume / mount metadata (static within the bucket)
    last(volume_name, time)       AS volume_name,
    last(mount_type, time)        AS mount_type,
    last(mount_source, time)      AS mount_source,
    last(driver, time)            AS driver,
    last(read_only, time)         AS read_only,
    last(propagation, time)       AS propagation,

    -- Volume usage
    avg(used_bytes)               AS used_bytes_avg,
    max(used_bytes)               AS used_bytes_max,
    avg(available_bytes)          AS available_bytes_avg,
    min(available_bytes)          AS available_bytes_min,
    last(total_bytes, time)       AS total_bytes,
    avg(usage_percent)            AS usage_percent_avg,
    max(usage_percent)            AS usage_percent_max

FROM observability.volume_metrics
GROUP BY bucket, container_id, mount_destination
WITH NO DATA;

-- Real-time data included for the non-yet-materialized tail period
ALTER MATERIALIZED VIEW observability.volume_metrics_5m
    SET (timescaledb.materialized_only = false);

-- Refresh every 5 minutes; keep a 30-minute look-back window to handle late data
SELECT add_continuous_aggregate_policy(
    'observability.volume_metrics_5m',
    start_offset      => INTERVAL '30 minutes',
    end_offset        => INTERVAL '5 minutes',
    schedule_interval => INTERVAL '5 minutes',
    if_not_exists     => TRUE
);

-- Compress chunks older than 2 hours
-- (must be > start_offset to avoid conflicts with the refresh policy)
-- node_name is nullable; use container_id + mount_destination as segment keys
ALTER MATERIALIZED VIEW observability.volume_metrics_5m SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'container_id, mount_destination',
    timescaledb.compress_orderby   = 'bucket DESC'
);

SELECT add_compression_policy(
    'observability.volume_metrics_5m',
    compress_after => INTERVAL '2 hours',
    if_not_exists  => TRUE
);

SELECT add_retention_policy(
    'observability.volume_metrics_5m',
    drop_after    => INTERVAL '7 days',
    if_not_exists => TRUE
);
