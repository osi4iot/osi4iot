package main

import (
	"testing"
	"time"

	jwt_rc "github.com/golang-jwt/jwt/v5"
)

// The token of admin_api has the id of the user, which is a uuid.
func TestVerifyJWT(t *testing.T) {
	const id = "0198c0de-7a3b-7c41-9d52-3f6a1b2c4d5e"
	token, err := jwt_rc.NewWithClaims(jwt_rc.SigningMethodHS256, jwt_rc.MapClaims{
		"id": id, "email": "user@example.com", "action": "access", "exp": time.Now().Add(time.Minute).Unix(),
	}).SignedString([]byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	claims, err := VerifyJWT(token, "secret")
	if err != nil || claims.ID != id || claims.Email != "user@example.com" || claims.Action != "access" {
		t.Fatalf("claims %+v, error %v", claims, err)
	}
	if _, err := VerifyJWT(token, "another"); err == nil {
		t.Error("a token signed with another secret was accepted")
	}
}
