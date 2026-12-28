package main

import (
	"context"
	"time"
)

type Org struct {
	ID                string    `json:"id"`
	Name              string    `json:"name"`
	City              string    `json:"city"`
	Country           string    `json:"country"`
	Acronym           string    `json:"acronym"`
	Role              string    `json:"role"`
	BuildingID        string    `json:"building_id"`
	OrgHash           string    `json:"org_hash"`
	NATSAccessControl string    `json:"nats_access_control"`
	Created           time.Time `json:"created"`
	Updated           time.Time `json:"updated"`
}

// GetOrgsManagedByUserId are the organizations the user administers: as their administrator or as that of their account
// (the view org_admin)
func (m *AuthModel) GetOrgsManagedByUserId(userId string) ([]Org, error) {
	var orgs []Org
	// city and country are those of the organization's building (as admin_api reads them); without them the
	// query returned 7 columns for the 9 destinations of the Scan, and every organization administrator got no
	// permissions ("number of field descriptions must equal number of destinations, got 7 and 9")
	queryString := `SELECT platform.org.id, COALESCE(platform.org.name, ''),
	COALESCE(platform.org.acronym, ''), COALESCE(platform.org.role, ''),
	COALESCE(platform.building.city, '') AS city,
	COALESCE(platform.building.country, '') AS country,
	COALESCE(platform.org.building_id::text, '') AS "buildingId", COALESCE(platform.org.org_hash, '') AS "orgHash",
	COALESCE(platform.org.nats_access_control, 'None') AS "natsAccessControl"
	FROM platform.org
	INNER JOIN platform.org_admin ON platform.org.id = platform.org_admin.org_id
	LEFT JOIN platform.building ON platform.building.id = platform.org.building_id
	WHERE platform.org_admin.user_id = $1
	ORDER BY platform.org.id ASC`
	rows, err := m.db.Query(context.Background(), queryString, userId)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var org Org
		err := rows.Scan(&org.ID,
			&org.Name,
			&org.Acronym,
			&org.Role,
			&org.City,
			&org.Country,
			&org.BuildingID,
			&org.OrgHash,
			&org.NATSAccessControl,
		)
		if err != nil {
			return nil, err
		}
		orgs = append(orgs, org)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return orgs, nil
}
