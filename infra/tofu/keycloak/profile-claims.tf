locals {
  protocol_mappers = {
    display_name = {
      name           = "display-name-mapper"
      user_attribute = "displayName"
      claim_name     = "displayName"
      claim_type     = "String"
    }
    region = {
      name           = "wotb-region-mapper"
      user_attribute = "region"
      claim_name     = "wotb_region"
      claim_type     = "String"
    }
    account_id = {
      name           = "wotb-account-id-mapper"
      user_attribute = "wotb.account_id"
      claim_name     = "wotb_account_id"
      claim_type     = "String"
    }
    nickname = {
      name           = "wotb-nickname-mapper"
      user_attribute = "wotb.nickname"
      claim_name     = "wotb_nickname"
      claim_type     = "String"
    }
    verified = {
      name           = "wotb-verified-mapper"
      user_attribute = "wotb.verified"
      claim_name     = "wotb_verified"
      claim_type     = "boolean"
    }
  }
}
