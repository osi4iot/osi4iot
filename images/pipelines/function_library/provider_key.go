package function_library

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

const openMeteoDomain = ".open-meteo.com"

// providerURL is the request of a script to a data provider with the key that the organization may use, that of its
// account (Account admin › Providers). The key goes only to the servers of its provider, by https: a script cannot send it anywhere else.
//
// openmeteo: with a key, the commercial server (customer-<server>) and the key; without it, the free one, for
// non-commercial use only.
func providerURL(provider, address, key string) (string, error) {
	if provider != "openmeteo" {
		return "", fmt.Errorf("the provider %q is not openmeteo", provider)
	}
	u, err := url.Parse(address)
	if err != nil {
		return "", errors.New("the address is not valid")
	}
	host := strings.ToLower(u.Host)
	server, ok := strings.CutSuffix(host, openMeteoDomain)
	if u.Scheme != "https" || u.User != nil || !ok || server == "" || strings.Contains(server, ".") {
		return "", fmt.Errorf("the key of openmeteo is only for https://<server>%s", openMeteoDomain)
	}
	server = strings.TrimPrefix(server, "customer-")
	q := u.Query()
	q.Del("apikey")
	if key != "" {
		server = "customer-" + server
		q.Set("apikey", key)
	}
	u.Host, u.RawQuery = server+openMeteoDomain, q.Encode()
	return u.String(), nil
}

// WithoutURL is the error of a request without its address, which may have the key of a provider: for the logs.
func WithoutURL(err error) error {
	var failed *url.Error
	if errors.As(err, &failed) {
		return failed.Err
	}
	return err
}

// GetWithProviderKey is http.GetWithProviderKey(provider, url): a GET with the key of the organization for that data
// provider, which the script does not see. Without a key it asks as Get does.
func (h *Http) GetWithProviderKey(provider, address string) interface{} {
	const what = "get HTTP response with the key of a provider"
	ctx := h.context()
	// (the address is checked before the key is read)
	if _, err := providerURL(provider, address, ""); err != nil {
		h.log.Errorf("Failed to %s: %v", what, err)
		return nil
	}
	key, err := h.fm.GetGeoProviderKey(ctx, h.node.GetOrgId(), provider)
	if err != nil {
		h.log.Errorf("Failed to %s: %v", what, err)
		return nil
	}
	asked, err := providerURL(provider, address, key)
	if err != nil {
		h.log.Errorf("Failed to %s: %v", what, err)
		return nil
	}
	data, err := h.do(ctx, http.MethodGet, asked, nil, "")
	return h.answer(what, http.MethodGet, address, data, WithoutURL(err))
}
