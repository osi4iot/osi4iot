package main

import (
	"context"
	"fmt"
	"time"

	"github.com/nats-io/jwt/v2"
)

type Service struct {
	ID          string    `json:"id"`
	SvcHash     string    `json:"svc_hash"`
	GroupId     string    `json:"group_id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Created     time.Time `json:"created"`
	Updated     time.Time `json:"updated"`
}

func (m *AuthModel) GetServiceByHash(svcHash string) (*Service, error) {
	svc := &Service{}
	queryString := `SELECT id, COALESCE(svc_hash, ''), COALESCE(group_id::text, ''), COALESCE(name, ''), COALESCE(description, ''),
	COALESCE(created, to_timestamp(0)), COALESCE(updated, to_timestamp(0))
	FROM platform.nats_service 
	WHERE svc_hash = $1`
	err := m.db.QueryRow(context.Background(), queryString, svcHash).
		Scan(&svc.ID,
			&svc.SvcHash,
			&svc.GroupId,
			&svc.Name,
			&svc.Description,
			&svc.Created,
			&svc.Updated,
		)

	if err != nil {
		return nil, err
	}
	return svc, nil
}

func (m *AuthModel) GetServicesByGroupID(groupId string) ([]*Service, error) {
	svcs := []*Service{}
	queryString := `SELECT id, COALESCE(svc_hash, ''), COALESCE(group_id::text, ''), COALESCE(name, ''), COALESCE(description, ''),
	COALESCE(created, to_timestamp(0)), COALESCE(updated, to_timestamp(0))
	FROM platform.nats_service 
	WHERE group_id = $1`
	rows, err := m.db.Query(context.Background(), queryString, groupId)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		svc := &Service{}
		err := rows.Scan(&svc.ID,
			&svc.SvcHash,
			&svc.GroupId,
			&svc.Name,
			&svc.Description,
			&svc.Created,
			&svc.Updated,
		)
		if err != nil {
			return nil, err
		}
		svcs = append(svcs, svc)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return svcs, nil
}

func (s *Service) ServicePermissions(authModel *AuthModel) jwt.Permissions {
	groupId := s.GroupId
	group, err := authModel.GetGroupByID(groupId)
	if err != nil || group == nil {
		return defaultPermissions
	}

	svcHash := "svc_" + s.SvcHash
	return jwt.Permissions{
		Pub: jwt.Permission{
			Allow: []string{
				"_INBOX.*.*",
				// respuestas a usuarios de la plataforma, que piden con su buzón propio (inbox.go)
				"_INBOX_U_*.>",
				fmt.Sprintf("%s.*", svcHash),
			},
		},
		Sub: jwt.Permission{
			Allow: []string{
				"$SRV.INFO",
				fmt.Sprintf("$SRV.INFO.%s", svcHash),
				fmt.Sprintf("$SRV.INFO.%s.*", svcHash),
				"$SRV.PING",
				fmt.Sprintf("$SRV.PING.%s", svcHash),
				fmt.Sprintf("$SRV.PING.%s.*", svcHash),
				"$SRV.STATS",
				fmt.Sprintf("$SRV.STATS.%s", svcHash),
				fmt.Sprintf("$SRV.STATS.%s.*", svcHash),
				fmt.Sprintf("%s.*", svcHash),
			},
		},
	}
}
