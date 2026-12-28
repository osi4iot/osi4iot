package utils

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// The token of admin_api has the id of the user, which is a uuid: pipelines reads it when it signs in.
func TestTokenClaims(t *testing.T) {
	const id = "0198c0de-7a3b-7c41-9d52-3f6a1b2c4d5e"
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"id": id, "email": "user@example.com", "action": "access", "exp": time.Now().Add(time.Minute).Unix(),
	}).SignedString([]byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	claims, err := ParseTokenClaims(token)
	if err != nil || claims.Id != id || claims.Action != "access" {
		t.Errorf("claims %+v, error %v", claims, err)
	}
}
