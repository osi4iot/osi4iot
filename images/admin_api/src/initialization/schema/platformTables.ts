// The tables of the platform, in the schema platform of patroni_admin (docs/arquitectura_cuentas.md §14). It is the whole
// schema as a new platform gets it: a change in it goes here, and also in SCHEMA_CHANGES (platformSchema.ts) for the
// platforms that exist.
//
// account_id is in all the tables but those of the users, who may be in several accounts. Nobody writes it: a trigger
// takes it from what the row hangs from (ACCOUNT_PARENTS). Only org, building, account_member and the providers say it when
// inserted.

const IDENTITY = `
-- what the platform remembers of itself: initialized (its first start ended)
CREATE TABLE platform.platform_state (
	key   varchar(40) PRIMARY KEY,
	value jsonb       NOT NULL
);

CREATE TABLE platform.account (
	id          uuid PRIMARY KEY DEFAULT uuidv7(),
	account_uid varchar(40)  NOT NULL UNIQUE,
	name        varchar(190) NOT NULL,
	acronym     varchar(20)  NOT NULL UNIQUE,
	created     timestamptz  NOT NULL DEFAULT now(),
	updated     timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_account_name ON platform.account (lower(name));

-- password_hash says its own algorithm and parameters (PHC format); '' when the user has not registered yet
CREATE TABLE platform."user" (
	id                 uuid PRIMARY KEY DEFAULT uuidv7(),
	login              varchar(190) NOT NULL,
	email              varchar(190) NOT NULL,
	name               varchar(255) NOT NULL DEFAULT '',
	first_name         varchar(127) NOT NULL DEFAULT '',
	surname            varchar(127) NOT NULL DEFAULT '',
	password_hash      text         NOT NULL DEFAULT '',
	is_platform_admin  boolean      NOT NULL DEFAULT false,
	is_disabled        boolean      NOT NULL DEFAULT false,
	is_service_account boolean      NOT NULL DEFAULT false,
	nats_nkey          varchar(60)  UNIQUE,
	timezone           varchar(64)  NOT NULL DEFAULT '',
	telegram_user_id   bigint       UNIQUE,
	telegram_username  varchar(64)  NOT NULL DEFAULT '',
	last_seen_at       timestamptz,
	created            timestamptz  NOT NULL DEFAULT now(),
	updated            timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_user_login ON platform."user" (lower(login));
CREATE UNIQUE INDEX uq_user_email ON platform."user" (lower(email));

CREATE TABLE platform.refresh_token (
	id             uuid PRIMARY KEY DEFAULT uuidv7(),
	user_id        uuid        NOT NULL REFERENCES platform."user"(id) ON DELETE CASCADE,
	token          text        NOT NULL UNIQUE,
	previous_token text,
	created        timestamptz NOT NULL DEFAULT now(),
	updated        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_refresh_token_previous ON platform.refresh_token (previous_token);
CREATE INDEX idx_refresh_token_user ON platform.refresh_token (user_id);

-- the codes with which a user links its Telegram account
CREATE TABLE platform.telegram_link_code (
	code       varchar(16) PRIMARY KEY,
	user_id    uuid        NOT NULL REFERENCES platform."user"(id) ON DELETE CASCADE,
	expires_at timestamptz NOT NULL
);

-- the users of an account: those of its organizations (Member, added by a trigger), and its administrators
CREATE TABLE platform.account_member (
	account_id uuid        NOT NULL REFERENCES platform.account(id) ON DELETE CASCADE,
	user_id    uuid        NOT NULL REFERENCES platform."user"(id) ON DELETE CASCADE,
	role       varchar(16) NOT NULL DEFAULT 'Member' CHECK (role IN ('Admin', 'Member')),
	created    timestamptz NOT NULL DEFAULT now(),
	updated    timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (account_id, user_id)
);
CREATE INDEX idx_account_member_user ON platform.account_member (user_id);`;

const STRUCTURE = `
-- the sites: buildings and lands. A site is of one account, and its organizations share it (org_building)
CREATE TABLE platform.building (
	id                            uuid PRIMARY KEY DEFAULT uuidv7(),
	account_id                    uuid         NOT NULL REFERENCES platform.account(id),
	name                          varchar(190) NOT NULL,
	kind                          varchar(16)  NOT NULL DEFAULT 'building' CHECK (kind IN ('building', 'land')),
	geolocation                   point,
	geodata                       jsonb        NOT NULL DEFAULT '{}'::jsonb,
	address                       varchar(255),
	city                          varchar(255),
	state                         varchar(255),
	zip_code                      varchar(50),
	country                       varchar(255),
	outer_bounds                  float8[],
	building_file_name            varchar(100),
	building_file_last_modif_date varchar(100),
	created                       timestamptz  NOT NULL DEFAULT now(),
	updated                       timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (account_id, name)
);

CREATE TABLE platform.floor (
	id                         uuid PRIMARY KEY DEFAULT uuidv7(),
	account_id                 uuid        NOT NULL REFERENCES platform.account(id),
	building_id                uuid        NOT NULL REFERENCES platform.building(id) ON DELETE CASCADE,
	floor_number               integer     NOT NULL,
	name                       varchar(80),
	geodata                    jsonb       NOT NULL DEFAULT '{}'::jsonb,
	outer_bounds               float8[],
	floor_file_name            varchar(100),
	floor_file_last_modif_date varchar(100),
	created                    timestamptz NOT NULL DEFAULT now(),
	updated                    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_floor_building ON platform.floor (building_id, floor_number);

CREATE TABLE platform.space (
	id            uuid PRIMARY KEY DEFAULT uuidv7(),
	account_id    uuid        NOT NULL REFERENCES platform.account(id),
	space_uid     varchar(40) NOT NULL UNIQUE,
	floor_id      uuid        NOT NULL REFERENCES platform.floor(id) ON DELETE CASCADE,
	name          varchar(80) NOT NULL,
	feature_index integer     NOT NULL,
	geometry      jsonb       NOT NULL,
	outer_bounds  float8[],
	created       timestamptz NOT NULL DEFAULT now(),
	updated       timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT space_name_in_floor UNIQUE (floor_id, name) DEFERRABLE INITIALLY DEFERRED
);

-- building_id: the main site of the organization; geo_providers: the data providers whose key, of its account, it may use
CREATE TABLE platform.org (
	id                                   uuid PRIMARY KEY DEFAULT uuidv7(),
	account_id                           uuid         NOT NULL REFERENCES platform.account(id),
	name                                 varchar(190) NOT NULL,
	acronym                              varchar(20)  NOT NULL,
	role                                 varchar(20)  NOT NULL DEFAULT 'Generic' CHECK (role IN ('Main', 'Generic')),
	building_id                          uuid         REFERENCES platform.building(id) ON DELETE SET NULL,
	org_hash                             varchar(40)  NOT NULL UNIQUE,
	nats_access_control                  varchar(10)  NOT NULL DEFAULT 'Pub & Sub',
	gpu_usage_enabled                    boolean      NOT NULL DEFAULT false,
	rag_enabled                          boolean      NOT NULL DEFAULT false,
	llm_enabled                          boolean      NOT NULL DEFAULT false,
	llm_monthly_token_limit              bigint       NOT NULL DEFAULT 0,
	llm_token_warning_percent            smallint     NOT NULL DEFAULT 80,
	llm_token_notified                   varchar(20)  NOT NULL DEFAULT '',
	geo_providers                        text[]       NOT NULL DEFAULT '{}',
	telegram_enabled                     boolean      NOT NULL DEFAULT false,
	hashed_telegram_bot_token            text         NOT NULL DEFAULT '',
	hashed_telegram_webhook_secret_token text         NOT NULL DEFAULT '',
	fem_monthly_cpu_seconds              bigint       NOT NULL DEFAULT 0,
	fem_max_running_org                  integer      NOT NULL DEFAULT 0,
	fem_max_running_group                integer      NOT NULL DEFAULT 0,
	fem_pool                             varchar(40)  NOT NULL DEFAULT '',
	created                              timestamptz  NOT NULL DEFAULT now(),
	updated                              timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (account_id, name),
	UNIQUE (account_id, acronym)
);
CREATE UNIQUE INDEX uq_org_main ON platform.org (role) WHERE role = 'Main';

CREATE TABLE platform.org_member (
	org_id     uuid        NOT NULL REFERENCES platform.org(id) ON DELETE CASCADE,
	user_id    uuid        NOT NULL REFERENCES platform."user"(id) ON DELETE CASCADE,
	account_id uuid        NOT NULL REFERENCES platform.account(id),
	role       varchar(16) NOT NULL DEFAULT 'Viewer' CHECK (role IN ('None', 'Viewer', 'Editor', 'Admin')),
	created    timestamptz NOT NULL DEFAULT now(),
	updated    timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, user_id)
);
CREATE INDEX idx_org_member_user ON platform.org_member (user_id);

-- who administers each organization: its administrators and those of its account
CREATE VIEW platform.org_admin AS
	SELECT org_id, user_id FROM platform.org_member WHERE role = 'Admin'
	UNION
	SELECT o.id, m.user_id FROM platform.org o JOIN platform.account_member m ON m.account_id = o.account_id AND m.role = 'Admin';

CREATE TABLE platform.org_building (
	org_id      uuid   NOT NULL REFERENCES platform.org(id) ON DELETE CASCADE,
	building_id uuid   NOT NULL REFERENCES platform.building(id) ON DELETE CASCADE,
	account_id  uuid   NOT NULL REFERENCES platform.account(id),
	PRIMARY KEY (org_id, building_id)
);
CREATE INDEX idx_org_building_building ON platform.org_building (building_id);

-- the LLM providers of an account, which pays them, and the models of each one that its organizations may use
-- (docs/arquitectura_cuentas.md §15). position: the order they were chosen in; the first one is that of the nodes without any
CREATE TABLE platform.llm_provider (
	id            uuid PRIMARY KEY DEFAULT uuidv7(),
	account_id    uuid         NOT NULL REFERENCES platform.account(id) ON DELETE CASCADE,
	name          varchar(80)  NOT NULL,
	type          varchar(20)  NOT NULL,
	url           varchar(255) NOT NULL,
	encrypted_key text         NOT NULL DEFAULT '',
	key_end       varchar(4)   NOT NULL DEFAULT '',
	updated_by    varchar(255) NOT NULL DEFAULT '',
	created       timestamptz  NOT NULL DEFAULT now(),
	updated       timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (account_id, name)
);

CREATE TABLE platform.org_llm_model (
	org_id      uuid         NOT NULL REFERENCES platform.org(id) ON DELETE CASCADE,
	provider_id uuid         NOT NULL REFERENCES platform.llm_provider(id) ON DELETE CASCADE,
	model       varchar(190) NOT NULL,
	account_id  uuid         NOT NULL REFERENCES platform.account(id),
	position    integer      NOT NULL DEFAULT 0,
	PRIMARY KEY (org_id, provider_id, model)
);
CREATE INDEX idx_org_llm_model_provider ON platform.org_llm_model (provider_id);

-- the keys of the data providers of the maps
CREATE TABLE platform.geo_provider_key (
	account_id    uuid         NOT NULL REFERENCES platform.account(id) ON DELETE CASCADE,
	provider      varchar(40)  NOT NULL,
	encrypted_key text         NOT NULL,
	key_end       varchar(4)   NOT NULL DEFAULT '',
	updated_by    varchar(255) NOT NULL DEFAULT '',
	updated_at    timestamptz  NOT NULL DEFAULT now(),
	PRIMARY KEY (account_id, provider)
);

-- where the alarms of a group are sent
CREATE TABLE platform.notification_channel (
	id         uuid PRIMARY KEY DEFAULT uuidv7(),
	org_id     uuid         NOT NULL REFERENCES platform.org(id) ON DELETE CASCADE,
	account_id uuid         NOT NULL REFERENCES platform.account(id),
	uid        varchar(40)  NOT NULL UNIQUE,
	name       varchar(190) NOT NULL,
	type       varchar(20)  NOT NULL CHECK (type IN ('email', 'telegram')),
	settings   jsonb        NOT NULL DEFAULT '{}'::jsonb,
	created    timestamptz  NOT NULL DEFAULT now(),
	updated    timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_notification_channel_org ON platform.notification_channel (org_id);

-- mqtt_*: the credentials of its MQTT clients. places_mode: null until its places are chosen (placeDAL.ts)
CREATE TABLE platform."group" (
	id                               uuid PRIMARY KEY DEFAULT uuidv7(),
	org_id                           uuid         NOT NULL REFERENCES platform.org(id) ON DELETE CASCADE,
	account_id                       uuid         NOT NULL REFERENCES platform.account(id),
	name                             varchar(190) NOT NULL,
	acronym                          varchar(20)  NOT NULL,
	group_uid                        varchar(42)  NOT NULL UNIQUE,
	is_org_default_group             boolean      NOT NULL DEFAULT false,
	is_admin_group                   boolean      NOT NULL DEFAULT false,
	telegram_invitation_link         varchar(60)  NOT NULL DEFAULT '',
	telegram_chatid                  varchar(15)  NOT NULL DEFAULT '',
	email_notification_channel_id    uuid         REFERENCES platform.notification_channel(id) ON DELETE SET NULL,
	telegram_notification_channel_id uuid         REFERENCES platform.notification_channel(id) ON DELETE SET NULL,
	floor_number                     integer      NOT NULL DEFAULT 0,
	feature_index                    integer      NOT NULL DEFAULT 0,
	outer_bounds                     float8[],
	places_mode                      varchar(16),
	nats_access_control              varchar(10)  NOT NULL DEFAULT 'Pub & Sub',
	mqtt_password                    varchar(255) NOT NULL DEFAULT '',
	mqtt_salt                        varchar(40)  NOT NULL DEFAULT '',
	timezone                         varchar(64)  NOT NULL DEFAULT '',
	llm_enabled                      boolean      NOT NULL DEFAULT false,
	llm_monthly_token_limit          bigint       NOT NULL DEFAULT 0,
	llm_token_notified               varchar(20)  NOT NULL DEFAULT '',
	gpu_usage_enabled                boolean      NOT NULL DEFAULT false,
	rag_enabled                      boolean      NOT NULL DEFAULT false,
	chat_attachments_enabled         boolean      NOT NULL DEFAULT false,
	cfd_enabled                      boolean      NOT NULL DEFAULT false,
	created                          timestamptz  NOT NULL DEFAULT now(),
	updated                          timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (account_id, name),
	UNIQUE (account_id, acronym)
);
CREATE INDEX idx_group_org ON platform."group" (org_id);

-- the roles that a group makes (groupRole.ts)
CREATE TABLE platform.group_role (
	id          uuid         PRIMARY KEY DEFAULT uuidv7(),
	group_id    uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id  uuid         NOT NULL REFERENCES platform.account(id),
	name        varchar(40)  NOT NULL,
	description varchar(190) NOT NULL DEFAULT '',
	base        varchar(16)  NOT NULL CHECK (base IN ('Viewer', 'Editor')),
	permissions jsonb        NOT NULL,
	created     timestamptz  NOT NULL DEFAULT now(),
	updated     timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (group_id, id)
);
CREATE UNIQUE INDEX idx_group_role_name ON platform.group_role (group_id, lower(name));

CREATE TABLE platform.group_member (
	group_id   uuid        NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	user_id    uuid        NOT NULL REFERENCES platform."user"(id) ON DELETE CASCADE,
	account_id uuid        NOT NULL REFERENCES platform.account(id),
	role       varchar(16) NOT NULL CHECK (role IN ('Viewer', 'Editor', 'Admin')),
	role_id    uuid,
	created    timestamptz NOT NULL DEFAULT now(),
	updated    timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (group_id, user_id),
	CONSTRAINT group_member_role_of_group FOREIGN KEY (group_id, role_id) REFERENCES platform.group_role (group_id, id)
);
CREATE INDEX idx_group_member_user ON platform.group_member (user_id);
CREATE INDEX idx_group_member_role ON platform.group_member (role_id) WHERE role_id IS NOT NULL;

CREATE TABLE platform.group_place (
	id          uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id    uuid   NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id  uuid   NOT NULL REFERENCES platform.account(id),
	building_id uuid   REFERENCES platform.building(id) ON DELETE CASCADE,
	floor_id    uuid   REFERENCES platform.floor(id) ON DELETE CASCADE,
	space_id    uuid   REFERENCES platform.space(id) ON DELETE CASCADE,
	CONSTRAINT group_place_is_one CHECK (num_nonnulls(building_id, floor_id, space_id) = 1),
	UNIQUE (group_id, building_id),
	UNIQUE (group_id, floor_id),
	UNIQUE (group_id, space_id)
);

CREATE TABLE platform.nats_service (
	id          uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id    uuid        NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id  uuid        NOT NULL REFERENCES platform.account(id),
	svc_hash    varchar(40) NOT NULL UNIQUE,
	name        varchar(50),
	description varchar(190),
	created     timestamptz NOT NULL DEFAULT now(),
	updated     timestamptz NOT NULL DEFAULT now()
);`;

const ASSETS = `
-- context: a thing of the group (asset), or the asset of the control room of a group or of the overview of an organization
CREATE TABLE platform.asset (
	id                   uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id             uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id           uuid         NOT NULL REFERENCES platform.account(id),
	asset_uid            varchar(40)  NOT NULL UNIQUE,
	description          varchar(190) NOT NULL,
	context              varchar(16)  NOT NULL DEFAULT 'asset' CHECK (context IN ('asset', 'group', 'organization')),
	nature               varchar(16)  NOT NULL DEFAULT 'physical' CHECK (nature IN ('physical', 'conceptual')),
	type_name            varchar(40),
	icon_svg_file_name   varchar(100),
	icon_svg_string      text,
	icon_radio           real         NOT NULL DEFAULT 1.0,
	icon_size_factor     real         NOT NULL DEFAULT 1.0,
	geolocation_mode     varchar(40)  NOT NULL DEFAULT 'static',
	geolocation          point,
	floor_id             uuid         REFERENCES platform.floor(id) ON DELETE SET NULL,
	space_id             uuid         REFERENCES platform.space(id) ON DELETE SET NULL,
	marker_svg_file_name varchar(100),
	marker_svg_string    text,
	asset_state_format   jsonb        NOT NULL DEFAULT '{}'::jsonb,
	created              timestamptz  NOT NULL DEFAULT now(),
	updated              timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_asset_group_description ON platform.asset (group_id, lower(btrim(description)));
CREATE UNIQUE INDEX uq_asset_virtual_context ON platform.asset (group_id, context) WHERE context <> 'asset';
CREATE INDEX idx_asset_floor ON platform.asset (floor_id);
CREATE INDEX idx_asset_space ON platform.asset (space_id);

CREATE TABLE platform.topic (
	id                     uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id               uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id             uuid         NOT NULL REFERENCES platform.account(id),
	topic_type             varchar(40)  NOT NULL,
	topic_uid              varchar(40)  NOT NULL UNIQUE,
	description            varchar(190) NOT NULL DEFAULT '',
	message_schema         jsonb        NOT NULL DEFAULT '{}'::jsonb,
	message_schema_version integer      NOT NULL DEFAULT 1,
	nats_access_control    varchar(10)  NOT NULL DEFAULT 'Pub & Sub',
	created                timestamptz  NOT NULL DEFAULT now(),
	updated                timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_topic_group ON platform.topic (group_id);

-- every version of the message schema of each topic, written by the triggers (components/topic/messageSchema.ts)
CREATE TABLE platform.topic_message_schema (
	id             uuid PRIMARY KEY DEFAULT uuidv7(),
	topic_id       uuid        NOT NULL REFERENCES platform.topic(id) ON DELETE CASCADE,
	account_id     uuid        NOT NULL REFERENCES platform.account(id),
	version        integer     NOT NULL,
	message_schema jsonb       NOT NULL DEFAULT '{}'::jsonb,
	valid_from     timestamptz NOT NULL DEFAULT now(),
	valid_to       timestamptz,
	is_current     boolean     NOT NULL DEFAULT true,
	UNIQUE (topic_id, version)
);
CREATE UNIQUE INDEX uq_topic_message_schema_current ON platform.topic_message_schema (topic_id) WHERE is_current;

CREATE TABLE platform.asset_topic (
	asset_id   uuid        NOT NULL REFERENCES platform.asset(id) ON DELETE CASCADE,
	topic_id   uuid        NOT NULL REFERENCES platform.topic(id) ON DELETE CASCADE,
	account_id uuid        NOT NULL REFERENCES platform.account(id),
	topic_ref  varchar(40) NOT NULL,
	PRIMARY KEY (asset_id, topic_ref)
);
CREATE INDEX idx_asset_topic_topic ON platform.asset_topic (topic_id);

CREATE TABLE platform.sensor (
	id                 uuid PRIMARY KEY DEFAULT uuidv7(),
	asset_id           uuid         NOT NULL REFERENCES platform.asset(id) ON DELETE CASCADE,
	account_id         uuid         NOT NULL REFERENCES platform.account(id),
	sensor_uid         varchar(40)  NOT NULL UNIQUE,
	sensor_ref         varchar(20),
	topic_id           uuid         REFERENCES platform.topic(id) ON DELETE CASCADE,
	description        varchar(190) NOT NULL DEFAULT '',
	type_name          varchar(40),
	icon_svg_file_name varchar(100),
	icon_svg_string    text,
	measurements       jsonb        NOT NULL DEFAULT '{}'::jsonb,
	created            timestamptz  NOT NULL DEFAULT now(),
	updated            timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (asset_id, sensor_ref)
);
CREATE INDEX idx_sensor_topic ON platform.sensor (topic_id);

CREATE TABLE platform.device (
	id          uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id    uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id  uuid         NOT NULL REFERENCES platform.account(id),
	device_uid  varchar(40)  NOT NULL UNIQUE,
	name        varchar(190) NOT NULL,
	description text         NOT NULL DEFAULT '',
	secret_hash text,
	secret_salt text,
	is_disabled boolean      NOT NULL DEFAULT false,
	props       jsonb        NOT NULL DEFAULT '{}'::jsonb,
	created     timestamptz  NOT NULL DEFAULT now(),
	updated     timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (group_id, name)
);

-- the folders of the parquet files of each asset: a row per version of their schema (SCD2, scd2_s3_folder)
CREATE TABLE platform.s3_folder (
	id                  uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id            uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id          uuid         NOT NULL REFERENCES platform.account(id),
	asset_id            uuid         NOT NULL REFERENCES platform.asset(id) ON DELETE CASCADE,
	folderName          varchar(100) NOT NULL DEFAULT 'telemetry',
	parquet_schema      jsonb        NOT NULL DEFAULT '{}'::jsonb,
	last_s3_storage     timestamptz,
	parquet_file_count  integer      NOT NULL DEFAULT 0,
	parquet_total_bytes bigint       NOT NULL DEFAULT 0,
	version             integer      NOT NULL DEFAULT 1,
	valid_from          timestamptz  NOT NULL DEFAULT now(),
	valid_to            timestamptz,
	is_current          boolean      NOT NULL DEFAULT true,
	created             timestamptz  NOT NULL DEFAULT now(),
	updated             timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_s3_folder_active ON platform.s3_folder (asset_id, folderName) WHERE is_current;
CREATE INDEX idx_s3_folder_valid ON platform.s3_folder (asset_id, folderName, valid_from, valid_to);

-- the asset graph (docs/grafo_assets.md)
CREATE TABLE platform.asset_graph_node (
	id         uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id   uuid        NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id uuid        NOT NULL REFERENCES platform.account(id),
	node_uid   varchar(40) NOT NULL UNIQUE,
	kind       varchar(16) NOT NULL CHECK (kind IN ('folder', 'asset', 'device', 'topic', 'sensor')),
	asset_id   uuid        REFERENCES platform.asset(id) ON DELETE CASCADE,
	device_id  uuid        REFERENCES platform.device(id) ON DELETE CASCADE,
	topic_id   uuid        REFERENCES platform.topic(id) ON DELETE CASCADE,
	sensor_id  uuid        REFERENCES platform.sensor(id) ON DELETE CASCADE,
	name       varchar(190),
	props      jsonb       NOT NULL DEFAULT '{}'::jsonb,
	created    timestamptz NOT NULL DEFAULT now(),
	updated    timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT chk_graph_node_ref CHECK (
		num_nonnulls(asset_id, device_id, topic_id, sensor_id) = CASE WHEN kind = 'folder' THEN 0 ELSE 1 END AND
		CASE kind WHEN 'folder' THEN name IS NOT NULL WHEN 'asset' THEN asset_id IS NOT NULL
			WHEN 'device' THEN device_id IS NOT NULL WHEN 'topic' THEN topic_id IS NOT NULL ELSE sensor_id IS NOT NULL END)
);
CREATE UNIQUE INDEX uq_graph_node_asset_id ON platform.asset_graph_node (asset_id) WHERE asset_id IS NOT NULL;
CREATE UNIQUE INDEX uq_graph_node_device_id ON platform.asset_graph_node (device_id) WHERE device_id IS NOT NULL;
CREATE UNIQUE INDEX uq_graph_node_topic_id ON platform.asset_graph_node (topic_id) WHERE topic_id IS NOT NULL;
CREATE UNIQUE INDEX uq_graph_node_sensor_id ON platform.asset_graph_node (sensor_id) WHERE sensor_id IS NOT NULL;
CREATE INDEX idx_graph_node_group ON platform.asset_graph_node (group_id, kind);

-- one parent "contains" (the tree), and one asset measured by each sensor (measures: parent the sensor, child the asset;
-- the API gives it the other way round, asset → sensor)
CREATE TABLE platform.asset_graph_edge (
	id         uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id   uuid        NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id uuid        NOT NULL REFERENCES platform.account(id),
	parent_id  uuid        NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
	child_id   uuid        NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
	relation   varchar(32) NOT NULL DEFAULT 'contains',
	position   integer     NOT NULL DEFAULT 0,
	created    timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT chk_graph_edge_not_self CHECK (parent_id <> child_id),
	UNIQUE (parent_id, child_id, relation)
);
CREATE UNIQUE INDEX uq_graph_edge_one_parent ON platform.asset_graph_edge (child_id) WHERE relation = 'contains';
CREATE UNIQUE INDEX uq_graph_edge_one_measures ON platform.asset_graph_edge (parent_id) WHERE relation = 'measures';
CREATE INDEX idx_graph_edge_child ON platform.asset_graph_edge (child_id, relation);
CREATE INDEX idx_graph_edge_group ON platform.asset_graph_edge (group_id);

-- what a role of the group has in the assets of a folder, when it is by folders (docs/roles_por_carpetas.md)
CREATE TABLE platform.group_role_folder (
	role_id    uuid       NOT NULL REFERENCES platform.group_role(id) ON DELETE CASCADE,
	node_id    uuid       NOT NULL REFERENCES platform.asset_graph_node(id) ON DELETE CASCADE,
	account_id uuid       NOT NULL REFERENCES platform.account(id),
	level      varchar(8) NOT NULL CHECK (level IN ('hidden', 'see', 'edit')),
	PRIMARY KEY (role_id, node_id)
);
CREATE INDEX idx_group_role_folder_node ON platform.group_role_folder (node_id);

-- the asset above each subasset, through its folders (their names from the top: its path); a root asset has no row
CREATE VIEW platform.asset_graph_parent AS
	WITH RECURSIVE up (asset_id, cur, path, depth) AS (
		SELECT n.asset_id, e.parent_id, ARRAY[]::text[], 1
		FROM platform.asset_graph_node n
		JOIN platform.asset_graph_edge e ON e.child_id = n.id AND e.relation = 'contains'
		WHERE n.kind = 'asset'
		UNION ALL
		SELECT up.asset_id, e.parent_id, ARRAY[f.name::text] || up.path, up.depth + 1
		FROM up
		JOIN platform.asset_graph_node f ON f.id = up.cur AND f.kind = 'folder'
		JOIN platform.asset_graph_edge e ON e.child_id = f.id AND e.relation = 'contains'
		WHERE up.depth < 64
	)
	SELECT up.asset_id, p.asset_id AS parent_asset_id, up.path
	FROM up JOIN platform.asset_graph_node p ON p.id = up.cur AND p.kind = 'asset';`;

const TWINS = `
CREATE TABLE platform.ml_model (
	id           uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id     uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id   uuid         NOT NULL REFERENCES platform.account(id),
	ml_model_uid varchar(40)  NOT NULL UNIQUE,
	description  varchar(190) NOT NULL,
	created      timestamptz  NOT NULL DEFAULT now(),
	updated      timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (group_id, description)
);

-- one digital twin per root asset
CREATE TABLE platform.digital_twin (
	id                                             uuid PRIMARY KEY DEFAULT uuidv7(),
	group_id                                       uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id                                     uuid         NOT NULL REFERENCES platform.account(id),
	asset_id                                       uuid         NOT NULL UNIQUE REFERENCES platform.asset(id) ON DELETE CASCADE,
	digital_twin_uid                               varchar(40)  NOT NULL UNIQUE,
	description                                    varchar(190) NOT NULL DEFAULT '',
	type                                           varchar(40),
	max_num_resfem_files                           smallint     NOT NULL DEFAULT 1,
	chat_assistant_enabled                         boolean      NOT NULL DEFAULT false,
	chat_assistant_language                        varchar(20)  NOT NULL DEFAULT 'none',
	chat_assistant_second_language                 varchar(20)  NOT NULL DEFAULT 'none',
	chat_assistant_voice_language                  varchar(20)  NOT NULL DEFAULT 'question',
	chat_mobile_voice_enabled                      boolean      NOT NULL DEFAULT false,
	chat_telegram_chat_id                          varchar(32)  NOT NULL DEFAULT '',
	digital_twin_simulation_format                 jsonb        NOT NULL DEFAULT '{}'::jsonb,
	digital_twin_simulation_format_file_name       varchar(255) NOT NULL DEFAULT '-',
	digital_twin_simulation_format_last_modif_date varchar(100) NOT NULL DEFAULT '-',
	pipeline_file_name                             varchar(100) NOT NULL DEFAULT '-',
	pipeline_file_last_modif_date                  varchar(100) NOT NULL DEFAULT '-',
	pipeline_requires_gpu                          boolean      NOT NULL DEFAULT false,
	viewer_settings                                jsonb        NOT NULL DEFAULT '{}'::jsonb,
	created                                        timestamptz  NOT NULL DEFAULT now(),
	updated                                        timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_digital_twin_group ON platform.digital_twin (group_id);

-- the tabs of the pipeline of a digital twin (components/digitalTwin/pipelineTabs.ts, docs/pestanas_pipeline.md), each
-- with its nodes. json and not jsonb: it keeps the text as it was written. platform.pipeline_data gives the whole pipeline
CREATE TABLE platform.pipeline_tab (
	digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	tab_uid         varchar(40)  NOT NULL,
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	name            varchar(60)  NOT NULL,
	class           varchar(8)   NOT NULL CHECK (class IN ('View', 'Operate')),
	position        smallint     NOT NULL,
	enabled         boolean      NOT NULL DEFAULT true,
	nodes           json         NOT NULL DEFAULT '[]'::json,
	revision        integer      NOT NULL DEFAULT 1,
	updated_by      varchar(255) NOT NULL DEFAULT '',
	updated         timestamptz  NOT NULL DEFAULT now(),
	-- saved by somebody who reaches some folders of the group: it only reaches the asset of the digital twin
	limited         boolean      NOT NULL DEFAULT false,
	PRIMARY KEY (digital_twin_id, tab_uid)
);

CREATE TABLE platform.digital_twin_topic (
	digital_twin_id uuid        NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	topic_id        uuid        NOT NULL REFERENCES platform.topic(id) ON DELETE CASCADE,
	account_id      uuid        NOT NULL REFERENCES platform.account(id),
	topic_ref       varchar(40) NOT NULL
);
CREATE INDEX idx_digital_twin_topic_twin ON platform.digital_twin_topic (digital_twin_id);
CREATE INDEX idx_digital_twin_topic_topic ON platform.digital_twin_topic (topic_id);

CREATE TABLE platform.digital_twin_sensor (
	digital_twin_id uuid   NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	sensor_id       uuid   NOT NULL REFERENCES platform.sensor(id) ON DELETE CASCADE,
	account_id      uuid   NOT NULL REFERENCES platform.account(id)
);
CREATE INDEX idx_digital_twin_sensor_twin ON platform.digital_twin_sensor (digital_twin_id);
CREATE INDEX idx_digital_twin_sensor_sensor ON platform.digital_twin_sensor (sensor_id);

-- the 3D models of the slides (slide_id is a scope: slide, or slide:frame)
CREATE TABLE platform.digital_twin_slide_model (
	digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	slide_id        varchar(81)  NOT NULL,
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	file_name       varchar(200) NOT NULL,
	sensors_ref     text[]       NOT NULL DEFAULT '{}',
	updated_at      timestamptz  NOT NULL DEFAULT now(),
	PRIMARY KEY (digital_twin_id, slide_id)
);

CREATE TABLE platform.viewer_layout (
	digital_twin_id uuid         PRIMARY KEY REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	group_id        uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	layout          jsonb        NOT NULL,
	updated_by      varchar(255) NOT NULL DEFAULT '',
	updated_at      timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_viewer_layout_group ON platform.viewer_layout (group_id);

CREATE TABLE platform.knowledge_document (
	group_id   uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	file_name  varchar(200) NOT NULL,
	account_id uuid         NOT NULL REFERENCES platform.account(id),
	title      varchar(200) NOT NULL DEFAULT '',
	created    timestamptz  NOT NULL DEFAULT now(),
	updated    timestamptz  NOT NULL DEFAULT now(),
	PRIMARY KEY (group_id, file_name)
);

CREATE TABLE platform.digital_twin_knowledge_document (
	digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	group_id        uuid         NOT NULL,
	file_name       varchar(200) NOT NULL,
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	PRIMARY KEY (digital_twin_id, file_name),
	FOREIGN KEY (group_id, file_name) REFERENCES platform.knowledge_document(group_id, file_name) ON DELETE CASCADE
);
CREATE INDEX idx_digital_twin_knowledge_document_file ON platform.digital_twin_knowledge_document (group_id, file_name);

-- the FEM models of a digital twin (components/femModel, docs/modelos_fem.md) and their versions, which do not change. Their
-- files are in the bucket (femModelStore.ts). state: uploading, preparing (pipelines reads its file), ready, invalid (it is
-- seen, but cannot be calculated), geometry (a CAD file without a mesh yet) or failed (its file has no model). Version 0 is the draft, what an Editor has not saved
-- yet, one a model: it may also be 'draft' (not checked), revision changes with each change, and base is the version it
-- comes from, whose mesh it has. source_version: the version with the file that its mesh comes from
CREATE TABLE platform.fem_model (
	id              uuid         PRIMARY KEY DEFAULT uuidv7(),
	digital_twin_id uuid         NOT NULL REFERENCES platform.digital_twin(id) ON DELETE CASCADE,
	account_id      uuid         NOT NULL REFERENCES platform.account(id),
	name            varchar(40)  NOT NULL,
	title           varchar(190) NOT NULL DEFAULT '',
	-- 'pipeline': a FEM Runner node keeps here the models that it is sent, which are only read (femModelKept.ts)
	made_by         varchar(20)  NOT NULL DEFAULT '',
	created_by      varchar(190) NOT NULL DEFAULT '',
	created         timestamptz  NOT NULL DEFAULT now(),
	updated         timestamptz  NOT NULL DEFAULT now(),
	UNIQUE (digital_twin_id, name)
);

CREATE TABLE platform.fem_model_version (
	fem_model_id uuid         NOT NULL REFERENCES platform.fem_model(id) ON DELETE CASCADE,
	version      integer      NOT NULL,
	account_id   uuid         NOT NULL REFERENCES platform.account(id),
	state        varchar(20)  NOT NULL DEFAULT 'uploading',
	origin       varchar(20)  NOT NULL DEFAULT '',
	source_name  varchar(200) NOT NULL DEFAULT '',
	source_bytes bigint       NOT NULL DEFAULT 0,
	source_version integer    NOT NULL DEFAULT 1,
	base         integer      NOT NULL DEFAULT 0,
	revision     varchar(32)  NOT NULL DEFAULT '',
	note         varchar(500) NOT NULL DEFAULT '',
	mesh_hash    varchar(64)  NOT NULL DEFAULT '',
	source_hash  varchar(64)  NOT NULL DEFAULT '', -- of a model made by the pipeline
	summary      jsonb        NOT NULL DEFAULT '{}'::jsonb,
	problems     jsonb        NOT NULL DEFAULT '[]'::jsonb,
	error        text         NOT NULL DEFAULT '',
	attempts     integer      NOT NULL DEFAULT 0,
	attempted    timestamptz,
	-- of a geometry, how it is meshed; what is prepared (femModelDAL.ts: PrepareTask) and the job of fem_runner that does it
	meshing      jsonb,
	task         varchar(10)  NOT NULL DEFAULT 'source',
	job_id       varchar(64)  NOT NULL DEFAULT '',
	created_by   varchar(190) NOT NULL DEFAULT '',
	created      timestamptz  NOT NULL DEFAULT now(),
	updated      timestamptz  NOT NULL DEFAULT now(),
	PRIMARY KEY (fem_model_id, version)
);

-- the jobs of fem_runner (components/femJob/femJobDAL.ts, docs/fem_runner.md). dispatch: where a queued job is, its input
-- being saved ('input'), waiting for the dispatcher ('waiting') or in FEM_JOBS ('sent'). points_*: the models of a study. fem_model_*: a run of
-- a FEM model of the digital twin, with the files of its version (model_files), and its results 'kept', 'removed' (the last
-- ones, the pinned ones and those in a slide are kept) or 'hidden' (deleted by an Editor: the row counts for the quota)
CREATE TABLE platform.fem_job (
	id               varchar(64)  PRIMARY KEY,
	org_id           uuid         NOT NULL REFERENCES platform.org(id) ON DELETE CASCADE,
	group_id         uuid         NOT NULL REFERENCES platform."group"(id) ON DELETE CASCADE,
	account_id       uuid         NOT NULL REFERENCES platform.account(id),
	digital_twin_id  uuid,
	asset_id         uuid,
	kind             varchar(20)  NOT NULL,
	state            varchar(20)  NOT NULL DEFAULT 'queued',
	state_rank       integer      NOT NULL DEFAULT 0,
	attempt          integer      NOT NULL DEFAULT 0,
	source           varchar(20)  NOT NULL,
	node_uid         varchar(40)  NOT NULL DEFAULT '',
	node_name        varchar(190) NOT NULL DEFAULT '',
	user_name        varchar(190) NOT NULL DEFAULT '',
	pool             varchar(40)  NOT NULL DEFAULT 'shared',
	dispatch         varchar(10)  NOT NULL DEFAULT 'sent',
	dispatched_at    timestamptz,
	slide            varchar(90)  NOT NULL DEFAULT '',
	fem              varchar(40)  NOT NULL DEFAULT '',
	by_editor        boolean      NOT NULL DEFAULT false,
	stream_seq       bigint,
	max_seconds      integer      NOT NULL DEFAULT 0,
	method           varchar(16)  NOT NULL DEFAULT '',
	attempt_cpu      jsonb        NOT NULL DEFAULT '{}'::jsonb,
	cpu_seconds      float8       NOT NULL DEFAULT 0,
	wall_seconds     float8       NOT NULL DEFAULT 0,
	memory_mb        integer      NOT NULL DEFAULT 0,
	peak_memory_mb   integer      NOT NULL DEFAULT 0,
	percent          integer,
	points_done      integer      NOT NULL DEFAULT 0,
	points_total     integer      NOT NULL DEFAULT 0,
	partial_done     integer      NOT NULL DEFAULT 0,
	replica          varchar(190) NOT NULL DEFAULT '',
	log              text         NOT NULL DEFAULT '',
	error            text         NOT NULL DEFAULT '',
	warnings         jsonb        NOT NULL DEFAULT '[]'::jsonb,
	files            jsonb        NOT NULL DEFAULT '[]'::jsonb,
	set_name         varchar(200) NOT NULL DEFAULT '',
	result_bytes     bigint       NOT NULL DEFAULT 0,
	saved_to_slide   boolean      NOT NULL DEFAULT false,
	save_error       text         NOT NULL DEFAULT '',
	ended            boolean      NOT NULL DEFAULT false,
	cancel_requested boolean      NOT NULL DEFAULT false,
	fem_model_id     uuid         REFERENCES platform.fem_model(id) ON DELETE SET NULL,
	fem_model_version integer,
	model_files      jsonb,
	parameters       jsonb        NOT NULL DEFAULT '{}'::jsonb,
	pinned           boolean      NOT NULL DEFAULT false,
	results          varchar(10)  NOT NULL DEFAULT 'kept',
	created_at       timestamptz  NOT NULL DEFAULT now(),
	started_at       timestamptz,
	finished_at      timestamptz,
	updated_at       timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_fem_job_org_state ON platform.fem_job (org_id, state);
CREATE INDEX idx_fem_job_active ON platform.fem_job (dispatch, created_at) WHERE state IN ('queued', 'running');
CREATE INDEX idx_fem_job_group_created ON platform.fem_job (group_id, created_at DESC);
CREATE INDEX idx_fem_job_fem_model ON platform.fem_job (fem_model_id, created_at DESC) WHERE fem_model_id IS NOT NULL;
CREATE INDEX idx_fem_job_twin_created ON platform.fem_job (digital_twin_id, created_at DESC);

-- a row per event that brings lines of the log: its key makes an event that arrives twice change nothing
CREATE TABLE platform.fem_job_log (
	id         bigint GENERATED BY DEFAULT AS IDENTITY,
	job_id     varchar(64) NOT NULL REFERENCES platform.fem_job(id) ON DELETE CASCADE,
	account_id uuid        NOT NULL REFERENCES platform.account(id),
	attempt    integer     NOT NULL,
	line_from  integer     NOT NULL,
	lines      jsonb       NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (job_id, attempt, line_from)
);
CREATE INDEX idx_fem_job_log_created ON platform.fem_job_log (created_at);`;

export const PLATFORM_TABLES_SQL = [IDENTITY, STRUCTURE, ASSETS, TWINS].join("\n");
