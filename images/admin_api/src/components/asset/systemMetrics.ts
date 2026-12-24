// The data of the "System metrics" panel of the digital twin of the asset "System monitoring" (asset graph G4e,
// docs/grafo_assets.md §22.7): what its six Grafana dashboards showed, from the observability.* tables of the IoT
// database (TimescaleDB), for the platform's administrators (GET /system_metrics/:groupId/:digitalTwinId?view=…).
// Each view answers its figures, its tables and its series; a series is { name, points: [[ms, value]] } with at most
// MAX_POINTS points (the values of each interval averaged; the counters of bytes turned into a rate per second).
import { timescaledbReadQuery } from "../../config/timescaledb_config";

// the asset of the platform's group whose digital twin shows them
export const SYSTEM_MONITORING_ASSET = "System monitoring";

export const SYSTEM_METRICS_VIEWS = ["overview", "hosts", "containers", "volumes", "logs", "wal"] as const;
export type SystemMetricsView = (typeof SYSTEM_METRICS_VIEWS)[number];
export const isSystemMetricsView = (v: unknown): v is SystemMetricsView => SYSTEM_METRICS_VIEWS.includes(v as SystemMetricsView);

export const MAX_POINTS = 300;
export const MAX_RANGE_MS = 31 * 24 * 3600 * 1000;
export const MIN_BUCKET_S = 15;
export const MAX_LOG_ENTRIES = 500;
export const LOG_LEVELS = ["debug", "info", "warn", "error", "fatal"];

export interface SystemMetricsQuery {
	from: number;
	to: number;
	service: string[] | null;
	node: string[] | null;
	replica: string[] | null;
	level: string[] | null;
	text: string | null;
}

export interface MetricsSeries {
	name: string;
	points: [number, number | null][];
}

// The query of the URL: the time range (ms since 1970; at most MAX_RANGE_MS, the last hour by default) and the filters
// (lists separated by commas). A string: what is wrong.
export const systemMetricsQueryOf = (q: Record<string, unknown>, now = Date.now()): SystemMetricsQuery | string => {
	const timeOf = (v: unknown, fallback: number) => (v === undefined || v === "" ? fallback : Number(v));
	const to = timeOf(q.to, now);
	const from = timeOf(q.from, to - 3600_000);
	if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return "from and to are times in ms, from before to";
	if (to - from > MAX_RANGE_MS) return "At most 31 days";
	const list = (v: unknown): string[] | null => {
		if (typeof v !== "string" || !v.trim()) return null;
		const items = v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
		return items.length ? items.map((s) => s.slice(0, 200)) : null;
	};
	const levels = list(q.level)?.filter((l) => LOG_LEVELS.includes(l)) ?? [];
	const level = levels.length ? levels : null;
	const text = typeof q.text === "string" && q.text.trim() ? q.text.trim().slice(0, 200) : null;
	return { from, to, service: list(q.service), node: list(q.node), replica: list(q.replica), level, text };
};

// the seconds of each interval of a series: the range in MAX_POINTS intervals, at least MIN_BUCKET_S
export const bucketSeconds = (from: number, to: number): number => Math.max(MIN_BUCKET_S, Math.ceil((to - from) / 1000 / MAX_POINTS));

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));

// rows { t, name, v } into series by name, in the order of their names
type SeriesRow = { t: Date | string | number; name: string | null; v: unknown };
export const toSeries = (list: Record<string, unknown>[]): MetricsSeries[] => {
	const byName = new Map<string, MetricsSeries>();
	for (const r of list as SeriesRow[]) {
		const name = r.name ?? "—";
		let s = byName.get(name);
		if (!s) byName.set(name, (s = { name, points: [] }));
		const v = num(r.v);
		s.points.push([new Date(r.t).getTime(), v !== null && Number.isFinite(v) ? v : null]);
	}
	return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
};

const RANGE = `time >= to_timestamp($1::double precision / 1000) AND time <= to_timestamp($2::double precision / 1000)`;
const BUCKET = `date_bin(make_interval(secs => $3::double precision), time, to_timestamp(0))`;

// a gauge (CPU %, memory %…): its mean in each interval, by name
const gauge = async (table: string, name: string, value: string, q: SystemMetricsQuery, where = "", params: unknown[] = []) =>
	toSeries(
		(
			await timescaledbReadQuery(
				`SELECT ${BUCKET} AS t, ${name} AS name, avg(${value}) AS v FROM observability.${table}
				WHERE ${RANGE} ${where} GROUP BY 1, 2 ORDER BY 1`,
				[q.from, q.to, bucketSeconds(q.from, q.to), ...params]
			)
		).rows
	);

// a counter of bytes (network): bytes per second between intervals, per key (a node, a container), by name; a
// counter that went back (a restart) gives no value
const rate = async (table: string, key: string, name: string, counter: string, q: SystemMetricsQuery, where = "", params: unknown[] = []) =>
	toSeries(
		(
			await timescaledbReadQuery(
				`WITH b AS (
					SELECT ${BUCKET} AS t, ${key} AS k, ${name} AS name, max(${counter}) AS c, max(time) AS lt
					FROM observability.${table} WHERE ${RANGE} ${where} GROUP BY 1, 2, 3
				)
				SELECT t, name, CASE WHEN c < lag(c) OVER w THEN NULL
					ELSE (c - lag(c) OVER w) / NULLIF(EXTRACT(EPOCH FROM (lt - lag(lt) OVER w)), 0) END AS v
				FROM b WINDOW w AS (PARTITION BY k ORDER BY t) ORDER BY t`,
				[q.from, q.to, bucketSeconds(q.from, q.to), ...params]
			)
		).rows
	);

// the colour codes some services write in their logs (garage, …): ESC [ … m
// eslint-disable-next-line no-control-regex
const ANSI_CODES = /\u001b\[[0-9;?]*[A-Za-z]/g;
export const stripAnsi = (v: unknown): string => String(v ?? "").replace(ANSI_CODES, "");

const rows = async (sql: string, params: unknown[] = []) => (await timescaledbReadQuery(sql, params)).rows;
const first = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0] ?? {};
const distinct = async (sql: string, params: unknown[] = []) => (await rows(sql, params)).map((r) => String(Object.values(r)[0] ?? "")).filter(Boolean);

// the filters of the containers (a list: those; null: all)
// a row without service is the node's own total (not a container): left out
const CONTAINER_FILTER = `AND service IS NOT NULL AND service != '' AND ($4::text[] IS NULL OR service = ANY($4)) AND ($5::text[] IS NULL OR node_name = ANY($5))
	AND ($6::text[] IS NULL OR replica_slot::text = ANY($6))`;
const CONTAINER_NAME = `service || '.' || CASE WHEN replica_slot = 0 THEN node_name ELSE replica_slot::text END`;

const overview = async (q: SystemMetricsQuery) => ({
	nodes: await first(
		`SELECT COUNT(DISTINCT node_id) FILTER (WHERE time > NOW() - INTERVAL '1 minute') AS active, COUNT(DISTINCT node_id) AS total
		FROM observability.host_metrics WHERE time > NOW() - INTERVAL '1 day'`
	),
	containers: await first(
		`SELECT COUNT(*) FILTER (WHERE state = 'running') AS running, COUNT(*) AS total FROM (
			SELECT DISTINCT ON (container_id) state FROM observability.container_metrics
			WHERE time > NOW() - INTERVAL '2 minutes' AND service IS NOT NULL AND service != ''
			ORDER BY container_id, time DESC) latest`
	),
	volumes: await first(
		`SELECT COUNT(DISTINCT volume_name) AS total FROM observability.volume_metrics
		WHERE ${RANGE} AND mount_type = 'volume' AND volume_name IS NOT NULL`,
		[q.from, q.to]
	),
});

const hosts = async (q: SystemMetricsQuery) => ({
	nodes: await first(
		`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE availability = 'active' AND state = 'ready') AS active
		FROM observability.host_node_state WHERE last_seen >= NOW() - INTERVAL '1 minute'`
	),
	latest: await rows(
		`SELECT node_name AS node, cpu_usage_percent AS "cpuPercent", memory_used_bytes AS "memoryUsed",
			memory_available_bytes AS "memoryAvailable", memory_total_bytes AS "memoryTotal",
			memory_usage_percent AS "memoryPercent", time
		FROM (SELECT DISTINCT ON (node_id) * FROM observability.host_metrics
			WHERE time > NOW() - INTERVAL '1 day' ORDER BY node_id, time DESC) latest
		ORDER BY node_name`
	),
	series: {
		cpu: await gauge("host_metrics", "node_name", "cpu_usage_percent", q),
		memory: await gauge("host_metrics", "node_name", "memory_usage_percent", q),
		received: await rate("host_metrics", "node_id", "node_name", "network_rx_bytes_total", q),
		transmitted: await rate("host_metrics", "node_id", "node_name", "network_tx_bytes_total", q),
	},
});

const containers = async (q: SystemMetricsQuery) => {
	const f = [q.service, q.node, q.replica];
	return {
		options: {
			services: await distinct(
				`SELECT DISTINCT service FROM observability.container_metrics
				WHERE time > NOW() - INTERVAL '2 minutes' AND service != '' ORDER BY 1`
			),
			nodes: await distinct(`SELECT DISTINCT node_name FROM observability.container_metrics WHERE time > NOW() - INTERVAL '2 minutes' ORDER BY 1`),
			replicas: await distinct(
				`SELECT DISTINCT replica_slot::text FROM observability.container_metrics
				WHERE time > NOW() - INTERVAL '2 minutes' AND replica_slot IS NOT NULL ORDER BY 1`
			),
		},
		counts: await first(
			`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE state = 'running') AS running FROM (
				SELECT DISTINCT ON (container_id) state FROM observability.container_metrics
				WHERE time > NOW() - INTERVAL '2 minutes' AND service IS NOT NULL AND service != ''
				AND ($1::text[] IS NULL OR node_name = ANY($1))
				ORDER BY container_id, time DESC) latest`,
			[q.node]
		),
		latest: await rows(
			`WITH ranked AS (
				SELECT *, ROW_NUMBER() OVER (PARTITION BY service, node_name, replica_slot ORDER BY time DESC) AS rn
				FROM observability.container_metrics
				WHERE time > NOW() - INTERVAL '2 minutes' AND service IS NOT NULL AND service != ''
				AND ($1::text[] IS NULL OR service = ANY($1)) AND ($2::text[] IS NULL OR node_name = ANY($2))
				AND ($3::text[] IS NULL OR replica_slot::text = ANY($3))
			), latest AS (SELECT * FROM ranked WHERE rn = 1), prev AS (SELECT * FROM ranked WHERE rn = 2)
			SELECT l.service, l.node_name AS node, l.replica_slot AS replica, l.state, l.cpu_usage_percent AS "cpuPercent",
				l.memory_working_set_bytes AS "memoryUsed", l.memory_limit_bytes AS "memoryTotal", l.memory_usage_percent AS "memoryPercent",
				CASE WHEN l.network_rx_bytes_total < p.network_rx_bytes_total THEN NULL
					ELSE (l.network_rx_bytes_total - p.network_rx_bytes_total) / NULLIF(EXTRACT(EPOCH FROM (l.time - p.time)), 0) END AS received,
				CASE WHEN l.network_tx_bytes_total < p.network_tx_bytes_total THEN NULL
					ELSE (l.network_tx_bytes_total - p.network_tx_bytes_total) / NULLIF(EXTRACT(EPOCH FROM (l.time - p.time)), 0) END AS transmitted,
				l.time
			FROM latest l LEFT JOIN prev p ON p.service = l.service AND p.node_name = l.node_name AND p.replica_slot = l.replica_slot
			ORDER BY l.service, l.node_name, l.replica_slot`,
			f
		),
		series: {
			cpu: await gauge("container_metrics", CONTAINER_NAME, "cpu_usage_percent", q, CONTAINER_FILTER, f),
			memory: await gauge("container_metrics", CONTAINER_NAME, "memory_usage_percent", q, CONTAINER_FILTER, f),
			received: await rate("container_metrics", "container_id", CONTAINER_NAME, "network_rx_bytes_total", q, CONTAINER_FILTER, f),
			transmitted: await rate("container_metrics", "container_id", CONTAINER_NAME, "network_tx_bytes_total", q, CONTAINER_FILTER, f),
		},
	};
};

const volumes = async (q: SystemMetricsQuery) => ({
	options: {
		nodes: await distinct(`SELECT DISTINCT node_name FROM observability.volume_metrics WHERE time > NOW() - INTERVAL '1 day' ORDER BY 1`),
		services: await distinct(`SELECT DISTINCT service FROM observability.volume_metrics WHERE time > NOW() - INTERVAL '1 day' ORDER BY 1`),
	},
	latest: await rows(
		`SELECT service, node_name AS node, volume_name AS volume, driver, used_bytes AS used, total_bytes AS total, time
		FROM (SELECT DISTINCT ON (node_name, volume_name) * FROM observability.volume_metrics
			WHERE volume_name != '' AND time > NOW() - INTERVAL '1 day'
			AND ($1::text[] IS NULL OR node_name = ANY($1)) AND ($2::text[] IS NULL OR service = ANY($2))
			ORDER BY node_name, volume_name, time DESC) latest
		ORDER BY service, node_name, volume_name`,
		[q.node, q.service]
	),
	series: {
		// the bytes used (the share of the disk is always about 0 % on a disk of terabytes)
		used: await gauge(
			"volume_metrics",
			`node_name || ' → ' || volume_name`,
			"used_bytes",
			q,
			`AND volume_name IS NOT NULL AND volume_name != '' AND ($4::text[] IS NULL OR node_name = ANY($4)) AND ($5::text[] IS NULL OR service = ANY($5))`,
			[q.node, q.service]
		),
	},
});

const logs = async (q: SystemMetricsQuery) => ({
	options: {
		services: await distinct(`SELECT DISTINCT service FROM observability.log_entries WHERE time > NOW() - INTERVAL '7 days' ORDER BY 1`),
		replicas: await distinct(
			`SELECT DISTINCT replica::text FROM observability.log_entries
			WHERE time > NOW() - INTERVAL '7 days' AND ($1::text[] IS NULL OR service = ANY($1)) ORDER BY 1`,
			[q.service]
		),
	},
	entries: (await rows(
		`SELECT time, level, service, replica, message, COALESCE(metadata::text, '{}') AS metadata
		FROM observability.log_entries
		WHERE ${RANGE} AND ($3::text[] IS NULL OR level = ANY($3)) AND ($4::text[] IS NULL OR service = ANY($4))
		AND ($5::text[] IS NULL OR replica::text = ANY($5))
		AND ($6::text IS NULL OR message ILIKE '%' || replace(replace(replace($6, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')
		ORDER BY time DESC LIMIT ${MAX_LOG_ENTRIES}`,
		[q.from, q.to, q.level, q.service, q.replica, q.text]
	)).map((entry) => ({ ...entry, message: stripAnsi(entry.message) })),
});

const wal = async (q: SystemMetricsQuery) => {
	const failures = await rows(
		`SELECT cluster, COALESCE(SUM(delta) FILTER (WHERE delta > 0), 0) AS failures FROM (
			SELECT cluster, failed_count - lag(failed_count) OVER (PARTITION BY cluster ORDER BY time) AS delta
			FROM observability.wal_archiver_metrics WHERE time > NOW() - INTERVAL '15 minutes') d
		GROUP BY cluster ORDER BY cluster`
	);
	const params = [q.from, q.to, bucketSeconds(q.from, q.to)];
	const newFailures = toSeries(
		await rows(
			`WITH d AS (SELECT time, cluster, GREATEST(failed_count - lag(failed_count) OVER (PARTITION BY cluster ORDER BY time), 0) AS delta
				FROM observability.wal_archiver_metrics WHERE ${RANGE})
			SELECT ${BUCKET} AS t, cluster AS name, sum(delta) AS v FROM d GROUP BY 1, 2 ORDER BY 1`,
			params
		)
	);
	return {
		failures15m: failures,
		latest: await rows(
			`SELECT cluster, archive_mode AS "archiveMode", failed_count AS failures, last_failed_wal AS "lastFailedWal",
				ready_files AS waiting, wal_bytes AS "walBytes", seconds_since_last_archive AS "sinceLastArchive",
				inactive_slots AS "inactiveSlots", slot_retained_bytes AS "slotRetainedBytes", time
			FROM (SELECT DISTINCT ON (cluster) * FROM observability.wal_archiver_metrics ORDER BY cluster, time DESC) latest
			ORDER BY cluster`
		),
		series: {
			failures: newFailures,
			waiting: await gauge("wal_archiver_metrics", "cluster", "ready_files", q),
			walBytes: await gauge("wal_archiver_metrics", "cluster", "wal_bytes", q),
			slotRetainedBytes: await gauge("wal_archiver_metrics", "cluster", "slot_retained_bytes", q),
			sinceLastArchive: await gauge("wal_archiver_metrics", "cluster", "NULLIF(seconds_since_last_archive, -1)", q),
		},
	};
};

// The data of a view; a table that the platform does not have (the WAL archiver off, an older platform): { missing }
export const getSystemMetrics = async (view: SystemMetricsView, q: SystemMetricsQuery): Promise<Record<string, unknown>> => {
	try {
		const data =
			view === "overview"
				? await overview(q)
				: view === "hosts"
					? await hosts(q)
					: view === "containers"
						? await containers(q)
						: view === "volumes"
							? await volumes(q)
							: view === "logs"
								? await logs(q)
								: await wal(q);
		return { view, from: q.from, to: q.to, bucketSeconds: bucketSeconds(q.from, q.to), ...data };
	} catch (error) {
		const e = error as { code?: string; message?: string };
		if (e.code === "42P01") return { view, from: q.from, to: q.to, missing: e.message ?? "a table is missing" };
		throw error;
	}
};
