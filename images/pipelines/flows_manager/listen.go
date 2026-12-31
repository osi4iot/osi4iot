package flows_manager

import (
	"context"
	"encoding/json"
	"fmt"
	"pipelines/common"
	"reflect"

	"github.com/nats-io/nats.go/jetstream"
)

func (fm *FlowsManager) Listen(ctx context.Context) {
	consumeCtx, err := fm.JsConsumer.Consume(func(msg jetstream.Msg) {
		// 0. a panic ends this message only (it is acknowledged by the defer below: it would fail again)
		defer common.Survive(fm.log, "admin message")
		// 1. Inmediate defer: decide Ack or Nak based on ctx at the end
		defer func() {
			select {
			case <-ctx.Done():
				msg.Nak() // shutdown in progress, discard
			default:
				msg.Ack() // processed successfully
			}
		}()

		// 2. Intial check: if we're already in shutdown, exit before processing
		select {
		case <-ctx.Done():
			return
		default:
		}

		var adminMsg common.AdminMessage
		if err := json.Unmarshal(msg.Data(), &adminMsg); err != nil {
			fm.log.Errorf("Failed to unmarshal message: %v", err)
			return
		}
		fm.log.Infof("Received message in pipeline admin => component: %s, action: %s, id: %s",
			adminMsg.Component, adminMsg.Action, adminMsg.Id)
		encryptionSecretKey := fm.GetEncryptionSecretKey()

		switch adminMsg.Component {
		case "org":
			switch adminMsg.Action {
			case "create":
				fmt.Printf("Creating org with ID: %s\n", adminMsg.Id)
				org := fm.Admin.GetOrg(ctx, adminMsg.Id, encryptionSecretKey)
				if org != nil {
					fm.AddOrg(ctx, org)
				}
			case "update":
				org := fm.Admin.GetOrg(ctx, adminMsg.Id, encryptionSecretKey)
				if org != nil {
					gpuChanged, ragChanged, llmChanged := false, false, false
					if current := fm.GetOrg(org.Id); current != nil {
						llmChanged = !reflect.DeepEqual(current.LlmModels(), org.LlmModels())
						gpuChanged = current.GpuUsageEnabled != org.GpuUsageEnabled
						ragChanged = current.RagEnabled != org.RagEnabled
					}
					fm.UpdateOrg(ctx, org)
					if gpuChanged {
						fm.ApplyGpuPolicyChange(ctx, fm.GetDigitalTwinsInOrg(org.Id))
					}
					if ragChanged {
						fm.applyRagPolicyChange(ctx, fm.groupIDsInOrg(org.Id))
					}
					if llmChanged {
						fm.applyLlmPolicyChange(ctx, fm.GetDigitalTwinsInOrg(org.Id))
					}
				}
			case "delete":
				fm.DeleteOrg(ctx, adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "group":
			switch adminMsg.Action {
			case "create":
				group := fm.Admin.GetGroup(ctx, adminMsg.Id)
				if group != nil {
					fm.AddGroup(ctx, group)
				}
			case "update":
				group := fm.Admin.GetGroup(ctx, adminMsg.Id)
				if group != nil {
					gpuChanged, ragChanged, llmChanged := false, false, false
					if current := fm.GetGroup(group.Id); current != nil {
						llmChanged = current.LlmEnabled != group.LlmEnabled
						gpuChanged = current.GpuUsageEnabled != group.GpuUsageEnabled
						ragChanged = current.RagEnabled != group.RagEnabled
					}
					fm.UpdateGroup(group)
					if gpuChanged {
						fm.ApplyGpuPolicyChange(ctx, fm.GetDigitalTwinsInGroup(group.Id))
					}
					if ragChanged {
						fm.applyRagPolicyChange(ctx, []string{group.Id})
					}
					if llmChanged {
						fm.applyLlmPolicyChange(ctx, fm.GetDigitalTwinsInGroup(group.Id))
					}
				}
			case "delete":
				fm.DeleteGroup(ctx, adminMsg.Id)
				fm.deleteKnowledgeBase(ctx, adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "notification_channel":
			switch adminMsg.Action {
			case "create":
				channel := fm.Admin.GetNotificationChannel(ctx, adminMsg.Id)
				if channel != nil {
					fm.AddNotificationChannel(channel)
				}
			case "update":
				channel := fm.Admin.GetNotificationChannel(ctx, adminMsg.Id)
				if channel != nil {
					fm.UpdateNotificationChannel(channel)
				}
			case "delete":
				fm.DeleteNotificationChannel(adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "asset":
			switch adminMsg.Action {
			case "create":
				groupId := adminMsg.Context["groupId"].(string)
				asset := fm.Admin.GetAsset(ctx, groupId, adminMsg.Id)
				if asset != nil {

					fm.AddAsset(ctx, asset)
				}
			case "update":
				groupId := adminMsg.Context["groupId"].(string)
				asset := fm.Admin.GetAsset(ctx, groupId, adminMsg.Id)
				if asset != nil {
					fm.UpdateAsset(asset)
				}
			case "delete":
				fm.DeleteAsset(adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "sensor":
			switch adminMsg.Action {
			case "delete":
				fm.DeleteSensor(adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "topic":
			switch adminMsg.Action {
			case "create":
				groupId := adminMsg.Context["groupId"].(string)
				topic := fm.Admin.GetTopic(ctx, groupId, adminMsg.Id)
				if topic != nil {
					fm.AddTopic(topic)
				}
			case "update":
				groupId := adminMsg.Context["groupId"].(string)
				topic := fm.Admin.GetTopic(ctx, groupId, adminMsg.Id)
				if topic != nil {
					fm.updateTopicAndItsPipelines(ctx, topic)
				}
			case "delete":
				topicType := ""
				if topic := fm.GetTopic(adminMsg.Id); topic != nil {
					topicType = topic.TopicType
				}
				refs := fm.deleteAssetRefsOfTopic(adminMsg.Id)
				fm.DeleteTopic(adminMsg.Id)
				for _, ref := range refs {
					fm.refreshPipelinesOfAssetTopic(ctx, ref.AssetId, ref.TopicRef, topicType)
				}
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "asset_topic":
			switch adminMsg.Action {
			case "create":
				topicId := adminMsg.Context["topicId"].(string)
				topicRef := adminMsg.Context["topicRef"].(string)
				fm.AddAssetTopicRef(adminMsg.Id, topicId, topicRef)
				if topic := fm.GetTopic(topicId); topic != nil {
					fm.refreshPipelinesOfAssetTopic(ctx, adminMsg.Id, topicRef, topic.TopicType)
				}
			case "delete":
				topicRef := adminMsg.Context["topicRef"].(string)
				fm.DeleteAssetTopicRef(adminMsg.Id, topicRef)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "digital_twin_topic":
			switch adminMsg.Action {
			case "create":
				topicId := adminMsg.Context["topicId"].(string)
				topicRef := adminMsg.Context["topicRef"].(string)
				fm.AddDigitalTwinTopicRef(adminMsg.Id, topicRef, topicId)
			case "delete":
				topicRef := adminMsg.Context["topicRef"].(string)
				fm.DeleteDigitalTwinTopicRef(adminMsg.Id, topicRef)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "ml_model":
			switch adminMsg.Action {
			case "create":
				groupId := adminMsg.Context["groupId"].(string)
				mlModel := fm.Admin.GetMlModel(ctx, groupId, adminMsg.Id)
				if mlModel != nil {
					fm.AddMlModel(mlModel)
				}
			case "update":
				groupId := adminMsg.Context["groupId"].(string)
				mlModel := fm.Admin.GetMlModel(ctx, groupId, adminMsg.Id)
				if mlModel != nil {
					fm.UpdateMlModel(mlModel)
				}
			case "delete":
				fm.DeleteMlModel(adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "ml_model_file":
			switch adminMsg.Action {
			case "upload":
				groupId := adminMsg.Context["groupId"].(string)
				fm.GetMlModelFile(ctx, groupId, adminMsg.Id)

			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "digitalTwin":
			switch adminMsg.Action {
			case "create":
				groupId := adminMsg.Context["groupId"].(string)
				digitalTwin := fm.Admin.GetDigitalTwin(ctx, groupId, adminMsg.Id)
				if digitalTwin != nil {
					fm.AddDigitalTwin(ctx, digitalTwin, false)
				}
			case "update":
				groupId := adminMsg.Context["groupId"].(string)
				digitalTwin := fm.Admin.GetDigitalTwin(ctx, groupId, adminMsg.Id)
				if digitalTwin != nil {
					requiresGpuChanged := false
					if current := fm.GetDigitalTwin(digitalTwin.Id); current != nil {
						requiresGpuChanged = current.PipelineRequiresGpu != digitalTwin.PipelineRequiresGpu
					}
					fm.UpdateDigitalTwin(digitalTwin)
					if requiresGpuChanged {
						fm.ReconcilePipelineRequiresGpu(ctx, digitalTwin.Id)
					}
				}
			case "delete":
				fm.DeleteDigitalTwin(ctx, adminMsg.Id)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "assetGraph":
			// the Listen nodes of subassets follow the graph on its own subject
			// (common.AssetGraphSubject): nothing to keep here
		case "s3_folder":
			switch adminMsg.Action {
			case "create":
				groupId := adminMsg.Context["groupId"].(string)
				assetId := adminMsg.Context["assetId"].(string)
				assetS3Folder := fm.Admin.GetAssetS3Folder(ctx, groupId, assetId, adminMsg.Id)
				fm.AddAssetS3Folder(ctx, assetS3Folder)
			case "update":
				groupId := adminMsg.Context["groupId"].(string)
				assetId := adminMsg.Context["assetId"].(string)
				updatedField := adminMsg.Context["updatedField"].(string)
				assetS3Folder := fm.Admin.GetAssetS3Folder(ctx, groupId, assetId, adminMsg.Id)
				switch updatedField {
				case "parquet_schema":
				case "parquet_file_stats":
					fm.AddAssetS3Folder(ctx, assetS3Folder)
				}
			case "delete":
				assetId := adminMsg.Context["assetId"].(string)
				folderName := adminMsg.Context["folderName"].(string)
				fm.DeleteAssetS3Folder(ctx, assetId, folderName)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "femResults":
			switch adminMsg.Action {
			case "create":
				fm.AddFemResultsInDigitalTwin(ctx, adminMsg.Id, slideIdOf(adminMsg.Context), femModelOf(adminMsg.Context))
			case "delete":
				fm.DeleteFemResultsInDigitalTwin(adminMsg.Id, slideIdOf(adminMsg.Context), femModelOf(adminMsg.Context))
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		case "femModel":
			// A FEM model of a digital twin (its tab FEM Models): adminMsg.Id is the model.
			groupId, _ := adminMsg.Context["groupId"].(string)
			version, _ := adminMsg.Context["version"].(float64)
			if adminMsg.Action != "create" || groupId == "" || version < 1 {
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
			fm.PrepareFemModel(ctx, adminMsg.Id, groupId, int(version))
		case "knowledgeFile":
			// A document uploaded to, or deleted from, a group's
			// knowledge base; adminMsg.Id is the group.
			fileName, _ := adminMsg.Context["fileName"].(string)
			fm.knowledgeFileMessage(ctx, adminMsg.Action, adminMsg.Id, fileName)
		case "pipeline_action":
			digitalTwinId := adminMsg.Id
			switch adminMsg.Action {
			case "create":
				fm.CreatePipelineInDigitalTwin(ctx, digitalTwinId)
			case "update":
				fm.UpdatePipelineInDigitalTwin(ctx, digitalTwinId)
			case "stop":
				fm.StopNodesInDigitalTwin(ctx, digitalTwinId, "stop")
			case "start":
				reinitialize := adminMsg.Context["reinitialize"].(bool)
				fm.StartNodesInDigitalTwin(ctx, digitalTwinId, reinitialize)
			case "restart":
				reinitialize := adminMsg.Context["reinitialize"].(bool)
				fm.RestartNodesInDigitalTwin(ctx, digitalTwinId, reinitialize)
			case "delete":
				fm.DeletePipelineInDigitalTwin(ctx, digitalTwinId)
			default:
				fm.log.Errorf("Unknown action: %s for component: %s", adminMsg.Action, adminMsg.Component)
				return
			}
		default:
			fm.log.Errorf("Unknown component: %s", adminMsg.Component)
			return
		}

		msg.Ack()
		fm.log.Infof("Message in pipeline admin => component: %s, action: %s, id: %s processed successfully",
			adminMsg.Component, adminMsg.Action, adminMsg.Id)
	})

	if err != nil {
		fm.log.Errorf("Failed to start consumer: %v", err)
		return
	}

	go func() {
		<-ctx.Done()
		consumeCtx.Stop()
		fm.log.Info("JetStream consumer stopped")
	}()
}
