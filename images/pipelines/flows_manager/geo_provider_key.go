package flows_manager

import (
	"context"
	"fmt"
	"sync"
	"time"

	"pipelines/utils"
)

// The keys of the data providers of the maps that each organization may use, those of its account, read from admin_api (geoProviderKey.ts) and kept a few minutes in
// memory, so that a node that asks every few minutes does not ask admin_api each time; a key changed by the
// administrator is used at most geoKeyTTL later.
const geoKeyTTL = 5 * time.Minute

type geoKeyEntry struct {
	key  string
	read time.Time
}

var (
	geoKeysMu sync.Mutex
	geoKeys   = map[string]geoKeyEntry{}
)

func (fm *FlowsManager) GetGeoProviderKey(ctx context.Context, orgId string, provider string) (string, error) {
	cacheKey := fmt.Sprintf("%s/%s", orgId, provider)
	geoKeysMu.Lock()
	entry, ok := geoKeys[cacheKey]
	geoKeysMu.Unlock()
	if ok && time.Since(entry.read) < geoKeyTTL {
		return entry.key, nil
	}
	accountId, encrypted, err := fm.Admin.GetGeoProviderKey(ctx, orgId, provider)
	if err != nil {
		return "", fmt.Errorf("the key of %s could not be read: %w", provider, err)
	}
	key := ""
	if encrypted != "" {
		context := fmt.Sprintf("account:%s:geo:%s", accountId, provider)
		key, err = utils.DecryptWithContext(encrypted, fm.EncryptionSecretKey, &context)
		if err != nil {
			return "", fmt.Errorf("the key of %s could not be decrypted: %w", provider, err)
		}
	}
	geoKeysMu.Lock()
	geoKeys[cacheKey] = geoKeyEntry{key: key, read: time.Now()}
	geoKeysMu.Unlock()
	return key, nil
}
