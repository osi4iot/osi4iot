import { scheduleRootTwinsCheck } from "./components/digitalTwin/defaultTwin";
/* istanbul ignore file */
import "reflect-metadata";
import App from "./app";
import HealthCheckController from "./utils/healthCheck/healthCheck.controller";
import AuthenticationController from "./components/Authentication/authentication.controller";
import { logger } from "./config/winston";
import pool from "./config/dbconfig";
import { preparePlatformSchema } from "./initialization/schema/platformSchema";
import { initializePlatform } from "./initialization/platformInitialization";
import { refreshAllComputedMessageSchemas } from "./components/topic/messageSchema";
import OrganizationController from "./components/organization/organization.controller";
import ApplicationController from "./components/application/application.controller";
import GroupController from "./components/group/group.controller";
import TopicController from "./components/topic/topic.controller";
import DigitalTwinController from "./components/digitalTwin/digitalTwinController";
import GroupRoleController from "./components/groupRole/groupRole.controller";
import BuildingController from "./components/building/building.controller";
import MeasurementController from "./components/mesurement/measurement.controller";
import MLModelController from "./components/ml_model/ml_modelController";
import AssetController from "./components/asset/asset.controller";
import AssetFileController from "./components/assetFile/assetFile.controller";
import SensorController from "./components/sensor/sensor.controller";
import natsClient from "./config/natsConfig";
import process_env from "./config/api_config";
import S3FolderController from "./components/s3_folder/s3_folder.controller";
import GroupKnowledgeController from "./components/group/groupKnowledge.controller";
import BaseMapController from "./components/baseMap/baseMap.controller";
import AlarmHistoryController from "./components/alarmHistory/alarmHistory.controller";
import ApprovalHistoryController from "./components/approvalHistory/approvalHistory.controller";
import PipelineActionController from "./components/pipelineAction/pipelineAction.controller";
import { ensureHistoryRetention } from "./utils/eventHistory/eventHistory";
import LlmUsageController from "./components/llmUsage/llmUsage.controller";
import SkillController from "./components/skill/skill.controller";
import { seedBuiltinSkills } from "./components/skill/skillStorage";
import ViewerLayoutController from "./components/viewerLayout/viewerLayout.controller";
import TimeSeriesController from "./components/timeSeries/timeSeries.controller";
import ChatAttachmentController from "./components/chatAttachment/chatAttachment.controller";
import FemJobController from "./components/femJob/femJob.controller";
import FemModelController from "./components/femModel/femModel.controller";
import FemModelRunController from "./components/femModel/femModelRun.controller";
import ProviderController from "./components/provider/provider.controller";
import { startFemJobEvents } from "./components/femJob/femJobEvents";
import {
	scheduleChatAttachmentsCleanup,
} from "./components/chatAttachment/chatAttachmentDAL";
import AssetGraphController from "./components/assetGraph/assetGraph.controller";
import PlaceController from "./components/place/place.controller";
import AccountController from "./components/account/account.controller";

// What the platform can start without: a failure is logged
const optional = async (what: string, action: () => Promise<void> | void): Promise<void> => {
	try {
		await action();
	} catch (err) {
		logger.log("error", `${what}: %s`, err instanceof Error ? err.message : String(err));
	}
};

const main = async (): Promise<void> => {
	try {
		await preparePlatformSchema(pool);
		// (before the first contents, whose changes pipelines is told of; auth_callout lets it in without any data)
		await natsClient.connect();
		await initializePlatform();
		// the computed message schemas (sensors, simulation, fixed), in case what they depend on has changed
		await refreshAllComputedMessageSchemas();
		// (every replica takes them from one consumer)
		await optional("The events of the FEM jobs are not followed", startFemJobEvents);
		// the platform's built-in skills, in the bucket
		await seedBuiltinSkills();
		if (process_env.REPLICA === "1") {
			scheduleRootTwinsCheck((level, message) => logger.log(level, message));
			scheduleChatAttachmentsCleanup();
			await optional("The retention of the histories could not be set", ensureHistoryRetention);
		}

		// prettier-ignore
		const app = new App([
			new HealthCheckController(),
			new AuthenticationController(),
			new ApplicationController(),
			new AccountController(),
			new OrganizationController(),
			new BuildingController(),
			new PlaceController(),
			new GroupController(),
			new GroupKnowledgeController(),
			new BaseMapController(),
			new LlmUsageController(),
			new AlarmHistoryController(),
			new ApprovalHistoryController(),
			new PipelineActionController(),
			new ViewerLayoutController(),
			new ChatAttachmentController(),
			new FemJobController(),
			new FemModelController(),
			new FemModelRunController(),
			new AssetGraphController(),
			new ProviderController(),
			new TimeSeriesController(),
			new SkillController(),
			new AssetController(),
			new AssetFileController(),
			new S3FolderController(),
			new SensorController(),
			new TopicController(),
			new MeasurementController(),
			new DigitalTwinController(),
			new GroupRoleController(),
			new MLModelController(),
		]);
		app.listen();
	} catch (error: any) {
		logger.log("error", "Server initiation failed: %s ", error.message);
		logger.log("error", "Process finished");
		process.exit(1);
	}
};

void main();
