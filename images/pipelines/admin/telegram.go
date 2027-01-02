package admin

import (
	"context"
	"fmt"
	neturl "net/url"
	"strings"

	"pipelines/common"
	"pipelines/utils"
)

// LinkTelegramUser spends a link code that a user sent to its
// organization's bot ("/link <code>") and links the Telegram account to
// that user. Returns the user's login; an error for an unknown or expired
// code.
func (a *Admin) LinkTelegramUser(ctx context.Context, code string, telegramUserId int64, telegramUsername string) (string, error) {
	url := fmt.Sprintf("%s/application/telegram_link/", a.baseUrl)
	body := map[string]any{"code": code, "telegramUserId": telegramUserId, "telegramUsername": telegramUsername}
	response, err := utils.HttpPostWithJwt(ctx, url, body, a.accessToken)
	if err != nil {
		if strings.Contains(err.Error(), "404") || strings.Contains(err.Error(), "400") {
			return "", fmt.Errorf("the code is not valid or has expired")
		}
		return "", err
	}
	var answer struct {
		UserName string `json:"userName"`
	}
	if err := utils.UnmarshalData(response, &answer); err != nil {
		return "", err
	}
	return answer.UserName, nil
}

// GetTelegramApprover is the login of the platform user linked to the
// Telegram account when it administers the group ("" when it does not, or
// it is not linked).
func (a *Admin) GetTelegramApprover(ctx context.Context, groupId, digitalTwinId string, telegramUserId int64) (string, error) {
	url := fmt.Sprintf("%s/application/telegram_approver/%s/%d?digitalTwinId=%s", a.baseUrl, groupId, telegramUserId, neturl.QueryEscape(digitalTwinId))
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return "", err
	}
	var answer struct {
		UserName *string `json:"userName"`
	}
	if err := utils.UnmarshalData(response, &answer); err != nil {
		return "", err
	}
	if answer.UserName == nil {
		return "", nil
	}
	return *answer.UserName, nil
}

// GetTelegramGroupMember is the login of the platform user linked to the
// Telegram account when it may use the chat of the group's digital twins
// ("" when it may not, or it is not linked).
func (a *Admin) GetTelegramGroupMember(ctx context.Context, groupId, digitalTwinId string, telegramUserId int64) (string, error) {
	url := fmt.Sprintf("%s/application/telegram_member/%s/%d?digitalTwinId=%s", a.baseUrl, groupId, telegramUserId, neturl.QueryEscape(digitalTwinId))
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return "", err
	}
	var answer struct {
		UserName *string `json:"userName"`
	}
	if err := utils.UnmarshalData(response, &answer); err != nil {
		return "", err
	}
	if answer.UserName == nil {
		return "", nil
	}
	return *answer.UserName, nil
}

// GetGroupRole is the role of a platform user (its login) in a digital twin of a group:
// "Admin" (group, organization or platform administrator), "Editor",
// "Viewer", or "" when it is not a member; and the role of the group that it
// has, if any.
func (a *Admin) GetGroupRole(ctx context.Context, groupId, digitalTwinId, login string) (common.MemberRole, error) {
	url := fmt.Sprintf("%s/application/group_role/%s/%s?digitalTwinId=%s", a.baseUrl, groupId, neturl.PathEscape(login), neturl.QueryEscape(digitalTwinId))
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return common.MemberRole{}, err
	}
	// (a null role leaves it empty: not a member)
	var answer common.MemberRole
	if err := utils.UnmarshalData(response, &answer); err != nil {
		return common.MemberRole{}, err
	}
	return answer, nil
}

// GetGroupReach is what a platform user reaches in a group: nil all of it.
func (a *Admin) GetGroupReach(ctx context.Context, groupId, login string) (*common.Reach, error) {
	url := fmt.Sprintf("%s/application/group_reach/%s/%s", a.baseUrl, groupId, neturl.PathEscape(login))
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return nil, err
	}
	var answer struct {
		All       bool     `json:"all"`
		AssetUids []string `json:"assetUids"`
		TopicUids []string `json:"topicUids"`
	}
	if err := utils.UnmarshalData(response, &answer); err != nil {
		return nil, err
	}
	if answer.All {
		return nil, nil
	}
	return common.ReachOf(answer.AssetUids, answer.TopicUids), nil
}
