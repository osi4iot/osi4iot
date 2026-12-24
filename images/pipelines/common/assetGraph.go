package common

// Subasset is an asset under another one in the asset graph of its group
// (docs/grafo_assets.md), as admin_api gives it
// (GET /asset_graph/:groupId/subassets/:assetId): its folders from the top
// (Path), its fixed position (its base), the position kept in its state and
// the NATS subjects of its geolocation sensors.
type Subasset struct {
	AssetId         int               `json:"assetId"`
	AssetUid        string            `json:"assetUid"`
	Description     string            `json:"description"`
	AssetType       string            `json:"assetType"`
	GeolocationMode string            `json:"geolocationMode"`
	Longitude       float64           `json:"longitude"`
	Latitude        float64           `json:"latitude"`
	Path            []string          `json:"path"`
	Position        *SubassetPosition `json:"position"`
	NatsSubjects    []string          `json:"natsSubjects"`
}

// SubassetPosition is the position kept in the state of a subasset
type SubassetPosition struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	At        *string `json:"at"`
}

// AssetGraphSubject is where admin_api says that the asset graph of a group
// changed (auth_callout's AssetGraphSubject).
func AssetGraphSubject(groupUid string) string {
	return "assetgraph.Group_" + groupUid
}
