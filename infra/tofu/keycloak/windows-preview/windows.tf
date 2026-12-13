# Independent pilot root. Include the parent's versions.tf, profile-claims.tf
# and provider lock. Never use shared realm state. See ONLINE-RELEASE.md.
terraform {
  backend "local" {
    path = "/opt/wotb-tx/windows-1145/terraform.tfstate"
  }
}

provider "keycloak" {
  url              = "http://127.0.0.1:18080"
  realm            = "master"
  client_id        = "admin-cli"
  keycloak_version = "26.6.4"
}

variable "enabled" {
  type    = bool
  default = false
}

resource "keycloak_openid_client" "windows" {
  realm_id                        = "wotbtools"
  client_id                       = "wotbtools-windows"
  name                            = "WoTBTools Windows Preview"
  enabled                         = var.enabled
  access_type                     = "PUBLIC"
  standard_flow_enabled           = true
  implicit_flow_enabled           = false
  direct_access_grants_enabled    = false
  service_accounts_enabled        = false
  frontchannel_logout_enabled     = false
  pkce_code_challenge_method      = "S256"
  valid_redirect_uris             = ["http://127.0.0.1:49173/windows/login"]
  valid_post_logout_redirect_uris = ["http://127.0.0.1:49173/windows/logout"]
  web_origins                     = []

  lifecycle {
    prevent_destroy = true
  }
}

resource "keycloak_openid_audience_protocol_mapper" "api" {
  realm_id                 = "wotbtools"
  client_id                = keycloak_openid_client.windows.id
  name                     = "windows-api"
  included_custom_audience = "wotbtools-api"
  add_to_access_token      = true
  add_to_id_token          = false
}

resource "keycloak_openid_user_session_note_protocol_mapper" "broker" {
  realm_id            = "wotbtools"
  client_id           = keycloak_openid_client.windows.id
  name                = "windows-broker"
  session_note        = "identity_provider"
  claim_name          = "windows_provider"
  claim_value_type    = "String"
  add_to_access_token = true
  add_to_id_token     = false
  add_to_userinfo     = false
}

# Use the same profile claims as the Web and Android clients.
resource "keycloak_openid_user_attribute_protocol_mapper" "windows" {
  for_each            = local.protocol_mappers
  realm_id            = "wotbtools"
  client_id           = keycloak_openid_client.windows.id
  name                = each.value.name
  user_attribute      = each.value.user_attribute
  claim_name          = each.value.claim_name
  claim_value_type    = each.value.claim_type
  add_to_access_token = true
  add_to_id_token     = true
  add_to_userinfo     = true
}
