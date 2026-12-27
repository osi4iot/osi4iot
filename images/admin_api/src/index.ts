import { createMissingRootTwins, scheduleRootTwinsCheck } from "./components/digitalTwin/defaultTwin";
import { migrateDefaultPipelines } from "./components/digitalTwin/pipeline";
/* istanbul ignore file */
import "reflect-metadata";
import { ensureSlideModelTable, migrateFemGltfFiles, migrateRootModels } from "./components/digitalTwin/slideModels";
import App from "./app";
import HealthCheckController from "./utils/healthCheck/healthCheck.controller";
import AuthenticationController from "./components/Authentication/authentication.controller";
import { logger } from "./config/winston";
import { dataBaseInitialization } from "./initialization/migration";
import { completeCompatibilityViews, migrateToPlatformSchema } from "./initialization/platformSchema";
import { refreshAllComputedMessageSchemas } from "./components/topic/messageSchema";
import OrganizationController from "./components/organization/organization.controller";
import ApplicationController from "./components/application/application.controller";
import GroupController from "./components/group/group.controller";
import TopicController from "./components/topic/topic.controller";
import DigitalTwinController from "./components/digitalTwin/digitalTwinController";
import BuildingController from "./components/building/building.controller";
import MeasurementController from "./components/mesurement/measurement.controller";
import DashboardController from "./components/dashboard/dashboardController";
import MLModelController from "./components/ml_model/ml_modelController";
import AssetController from "./components/asset/asset.controller";
import TemplatePackageController from "./components/template/templatePackage.controller";
import SensorController from "./components/sensor/sensor.controller";
import natsClient from "./config/natsConfig";
import process_env from "./config/api_config";
import { migrateDigitalTwinsPipelineTopics } from "./components/digitalTwin/digitalTwinDAL";
import { migrateAssetDeviceTopicRefs } from "./components/asset/assetTopicRefs";
import S3FolderController from "./components/s3_folder/s3_folder.controller";
import GroupKnowledgeController from "./components/group/groupKnowledge.controller";
import BaseMapController from "./components/baseMap/baseMap.controller";
import LlmModelsController from "./components/organization/llmModels.controller";
import AlarmHistoryController from "./components/alarmHistory/alarmHistory.controller";
import ApprovalHistoryController from "./components/approvalHistory/approvalHistory.controller";
import { ensureEventHistoryTables } from "./utils/eventHistory/eventHistory";
import { LLM_USAGE_RETENTION_DAYS, ensureGroupTokenLimitColumns } from "./components/llmUsage/llmUsageDAL";
import { ensureAssetContextColumn, makeControlRoomsConceptual } from "./components/asset/controlRoom";
import LlmUsageController from "./components/llmUsage/llmUsage.controller";
import SkillController from "./components/skill/skill.controller";
import { seedBuiltinSkills } from "./components/skill/skillStorage";
import { createMissingAssetStateRows } from "./components/asset/assetStateDAL";
import {
	ensureDigitalTwinChatLanguageColumns,
	ensureDigitalTwinViewerSettingsColumn,
} from "./components/digitalTwin/digitalTwinDAL";
import ViewerLayoutController from "./components/viewerLayout/viewerLayout.controller";
import TimeSeriesController from "./components/timeSeries/timeSeries.controller";
import { ensureViewerLayoutTable } from "./components/viewerLayout/viewerLayoutDAL";
import { ensureRefreshTokenPreviousColumn } from "./components/Authentication/authenticationDAL";
import ChatAttachmentController from "./components/chatAttachment/chatAttachment.controller";
import FemJobController from "./components/femJob/femJob.controller";
import { ensureFemJobTables } from "./components/femJob/femJobDAL";
import { ensureGeoProviderKeyTable } from "./components/geoProviderKey/geoProviderKey";
import GeoProviderKeyController from "./components/geoProviderKey/geoProviderKey.controller";
import { startFemJobEvents } from "./components/femJob/femJobEvents";
import {
	ensureGroupChatAttachmentsColumn,
	scheduleChatAttachmentsCleanup,
} from "./components/chatAttachment/chatAttachmentDAL";
import AssetGraphController from "./components/assetGraph/assetGraph.controller";
import { createMissingGraphNodes, ensureAssetGraphTables } from "./components/assetGraph/assetGraphDAL";
import PlaceController from "./components/place/place.controller";
import { ensurePlaceTables, migratePlaces } from "./components/place/placeDAL";
import { renameNatsAccessControlColumns } from "./initialization/natsAccessControl";
import { ensureTemplateColumns } from "./components/template/templateColumns";
import { removeSensorDashboards } from "./components/sensor/sensorDashboardsMigration";
import { removePlatformDashboards } from "./components/group/dashboardsRemoval";

const main = async (): Promise<void> => {
	try {
		// (without the new names nothing works: a failure stops the start)
		const renamed = await renameNatsAccessControlColumns();
		if (renamed > 0) logger.log("info", `The NATS access control columns were renamed in ${renamed} tables`);
		// (nor without the tables in their schema)
		const tables = await migrateToPlatformSchema();
		if (tables > 0) logger.log("info", `${tables} tables of the platform were moved to the schema platform`);
		await dataBaseInitialization();
		// refresh tokens of older versions: the column with the replaced one (every replica, before serving)
		try {
			await ensureRefreshTokenPreviousColumn();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The previous_token column of the refresh tokens could not be added: %s", message);
		}
		// digital twins of older versions: the viewer_settings column (every replica, before serving)
		try {
			await ensureDigitalTwinViewerSettingsColumn();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The viewer_settings column of the digital twins could not be added: %s", message);
		}
		// digital twins of older versions: the columns of the bilingual chat
		try {
			await ensureDigitalTwinChatLanguageColumns();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The bilingual chat columns of the digital twins could not be added: %s", message);
		}
		// groups of older versions: the setting of the chat attachments (every replica, before serving)
		try {
			await ensureGroupChatAttachmentsColumn();
			await ensureGroupTokenLimitColumns();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The chat_attachments_enabled column of the groups could not be added: %s", message);
		}
		// the context of the assets (real ones, and the virtual ones of the control rooms)
		try {
			await ensureAssetContextColumn();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The context column of the assets could not be added: %s", message);
		}
		// the asset graph of the groups (docs/grafo_assets.md; every replica, before serving)
		try {
			await ensureAssetGraphTables();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The tables of the asset graph could not be created: %s", message);
		}
		// the templates (asset and sensor types): what each asset and sensor copied of its own (stage G3a; every
		// replica, before serving: the reads take these columns)
		try {
			await ensureTemplateColumns();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The template columns of the assets and sensors could not be added: %s", message);
		}
		// the sites, floors and spaces of the organizations, groups and assets (docs/lugares_y_espacios.md; every replica,
		// before serving: the reads take them)
		try {
			await ensurePlaceTables();
			if (process_env.REPLICA === "1") {
				const { floors, groups } = await migratePlaces();
				if (floors + groups > 0) logger.log("info", `Spaces made for ${floors} floors, and places for ${groups} groups`);
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The sites, floors and spaces could not be made ready: %s", message);
		}
		// the control rooms and organization overviews of older versions had a position
		if (process_env.REPLICA === "1") {
			try {
				const changed = await makeControlRoomsConceptual();
				if (changed > 0) logger.log("info", `${changed} control rooms are now conceptual assets, without position`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The control rooms could not be made conceptual: %s", message);
			}
		}
		// the layouts of the Viewer page (one per digital twin, saved by group administrators)
		try {
			await ensureViewerLayoutTable();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The viewer_layout table could not be created: %s", message);
		}
		// the 3D models of the slides of the viewers (every replica, before serving)
		try {
			await ensureSlideModelTable();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The digital_twin_slide_model table could not be created: %s", message);
		}
		// the FEM jobs of fem_runner and the limits of the organizations (every replica, before serving)
		try {
			await ensureFemJobTables();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The fem_job table could not be created: %s", message);
		}
		// the keys of the data providers of the maps (every replica, before serving)
		try {
			await ensureGeoProviderKeyTable();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The geo_provider_key table could not be created: %s", message);
		}
		// what still reads the tables in grafanadb (auth_callout, pipelines): the views of a new platform, and the new columns
		try {
			await completeCompatibilityViews();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The views of grafanadb could not be completed: %s", message);
		}
		// esquemas de mensaje calculados (sensores, simulación, fijos): por si ha cambiado algo de lo que dependen
		await refreshAllComputedMessageSchemas();
		await natsClient.connect();
		// the events of the FEM jobs, which every replica takes from one consumer
		try {
			await startFemJobEvents();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.log("error", "The events of the FEM jobs are not followed: %s", message);
		}
		// digital twins of older versions: the single "inject" topic instead of inject_1..inject_5,
		// and the "approval" topic
		if (process_env.REPLICA === "1") {
			try {
				await migrateDigitalTwinsPipelineTopics();
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The pipeline topics of the digital twins could not be migrated: %s", message);
			}
		}
		// digital twins of older versions: their 3D model and FEM results, from the root of their folder to their slides
		if (process_env.REPLICA === "1") {
			try {
				const moved = await migrateRootModels((message) => logger.log("info", message));
				if (moved > 0) logger.log("info", `The 3D models of ${moved} digital twins were moved to their slides`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The 3D models of the digital twins could not be moved to their slides: %s", message);
			}
		}
		// slides of before several FEM models: their FEM model (femGltfFile) becomes the FEM model "fem"
		if (process_env.REPLICA === "1") {
			try {
				const moved = await migrateFemGltfFiles((message) => logger.log("info", message));
				if (moved > 0) logger.log("info", `The FEM models of ${moved} slides were moved to their FEM model "fem"`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The FEM models of the slides could not be moved: %s", message);
			}
		}
		// device topics of the assets named by their type (dev2dtm_n, dtm2dev_n; the mobile asset had dev2pdb_5..7)
		if (process_env.REPLICA === "1") {
			try {
				await migrateAssetDeviceTopicRefs();
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The device topics of the assets could not be renamed: %s", message);
			}
		}
		// the sensors without Grafana dashboards of their own (asset graph G2c): those of older versions are deleted
		if (process_env.REPLICA === "1") {
			try {
				const deleted = await removeSensorDashboards();
				if (deleted !== null) logger.log("info", `The Grafana dashboards of the sensors were deleted: ${deleted}`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The Grafana dashboards of the sensors could not be deleted: %s", message);
			}
		}
		// no Grafana dashboards made by the platform (asset graph G4d): those of older versions are deleted
		if (process_env.REPLICA === "1") {
			try {
				const deleted = await removePlatformDashboards();
				if (deleted > 0) logger.log("info", `The Grafana dashboards of the platform were deleted: ${deleted}`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The Grafana dashboards of the platform could not be deleted: %s", message);
			}
		}
		// the nodes of the asset graph of what was there before it: the assets (G1), their devices, topics and sensors (G2)
		if (process_env.REPLICA === "1") {
			try {
				const groups = await createMissingGraphNodes();
				if (groups > 0) logger.log("info", `The asset graph of ${groups} groups completed`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The nodes of the asset graph could not be created: %s", message);
			}
		}
		// a digital twin for each root asset (asset graph G4b): those of older versions get the default one
		if (process_env.REPLICA === "1") {
			try {
				const made = await createMissingRootTwins((message) => logger.log("warn", message));
				if (made > 0) logger.log("info", `Default digital twins made for ${made} root assets`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The digital twins of the root assets could not be made: %s", message);
			}
			scheduleRootTwinsCheck((level, message) => logger.log(level, message));
		}
		// the default pipelines store also the measurements of the subassets: those of older versions, only of the asset
		if (process_env.REPLICA === "1") {
			try {
				const changed = await migrateDefaultPipelines((message) => logger.log("warn", message));
				if (changed > 0) logger.log("info", `${changed} default pipelines store now also the measurements of the subassets`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The default pipelines could not be completed: %s", message);
			}
		}
		// the row of each asset in the IoT DB's asset states (assets of older versions)
		if (process_env.REPLICA === "1") {
			try {
				const created = await createMissingAssetStateRows();
				if (created > 0) logger.log("info", `Asset states created for ${created} assets`);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The missing asset states could not be created: %s", message);
			}
		}
		// the history of alarms and approvals in the IoT database (clusters created before it), and the
		// retention of the LLM usage (2 years)
		if (process_env.REPLICA === "1") {
			try {
				await ensureEventHistoryTables(LLM_USAGE_RETENTION_DAYS);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.log("error", "The history tables of alarms and approvals could not be created: %s", message);
			}
		}
		// the platform's built-in skills, in the bucket (they do not stop the start if they fail)
		await seedBuiltinSkills();
		// the files attached to the chats are deleted after some days (one replica)
		if (process_env.REPLICA === "1") scheduleChatAttachmentsCleanup();

		// prettier-ignore
		const app = new App([
			new HealthCheckController(),
			new AuthenticationController(),
			new ApplicationController(),
			new OrganizationController(),
			new BuildingController(),
			new PlaceController(),
			new GroupController(),
			new GroupKnowledgeController(),
			new BaseMapController(),
			new LlmModelsController(),
			new LlmUsageController(),
			new AlarmHistoryController(),
			new ApprovalHistoryController(),
			new ViewerLayoutController(),
			new ChatAttachmentController(),
			new FemJobController(),
			new AssetGraphController(),
			new GeoProviderKeyController(),
			new TimeSeriesController(),
			new SkillController(),
			new AssetController(),
			new TemplatePackageController(),
			new S3FolderController(),
			new SensorController(),
			new TopicController(),
			new MeasurementController(),
			new DigitalTwinController(),
			new MLModelController(),
			new DashboardController(),
		]);
		app.listen();
	} catch (error: any) {
		logger.log("error", "Server initiation failed: %s ", error.message);
		logger.log("error", "Process finished");
		process.exit(1);
	}
};

void main();
