package common

import "maps"

// Reach is what of a group may be read and written (docs/roles_por_carpetas.md): by a person whose role goes by folders of
// the asset graph, or by a tab of a pipeline that such a person saved (limited: the root asset of its digital twin and what
// it contains). nil: the whole group.
type Reach struct {
	RootAssetUid string // of a limited tab
	AssetUids    map[string]bool
	TopicUids    map[string]bool
}

func (r *Reach) Asset(uid string) bool { return r == nil || r.AssetUids[uid] }
func (r *Reach) Topic(uid string) bool { return r == nil || r.TopicUids[uid] }

// And is what both reach.
func (r *Reach) And(other *Reach) *Reach {
	if r == nil {
		return other
	}
	if other == nil {
		return r
	}
	both := func(a, b map[string]bool) map[string]bool {
		out := maps.Clone(a)
		maps.DeleteFunc(out, func(uid string, _ bool) bool { return !b[uid] })
		return out
	}
	return &Reach{RootAssetUid: r.RootAssetUid, AssetUids: both(r.AssetUids, other.AssetUids), TopicUids: both(r.TopicUids, other.TopicUids)}
}

// ReachOf is the one of lists of uids.
func ReachOf(assetUids, topicUids []string) *Reach {
	set := func(uids []string) map[string]bool {
		out := make(map[string]bool, len(uids))
		for _, uid := range uids {
			out[uid] = true
		}
		return out
	}
	return &Reach{AssetUids: set(assetUids), TopicUids: set(topicUids)}
}
