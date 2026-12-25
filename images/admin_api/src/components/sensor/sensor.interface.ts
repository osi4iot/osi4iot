export default interface ISensor {
	id?: number;
	orgId?: number;
	groupId?: number;
	groupUid: string;
	assetId: number;
	assetUid: string;
	sensorUid: string;
	sensorRef: string;
	sensorType?: string;
	// its template; null: a custom sensor, or its template was deleted
	sensorTypeId: number | null;
	iconSvgString?: string;
	iconSvgFileName?: string;
	topicId: number;
	topicUid: string;
	topicType?: string; // e.g. "dev2pdb_wt" (only in some queries: the geolocation sensors)
	topicRef: string; // e.g. "dev2pdb_2" (asset_topic.topic_ref)
	description: string;
	measurements: string;
	created?: string;
	updated?: string;
}
