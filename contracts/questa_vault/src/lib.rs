#![no_std]

pub mod types;

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env, Map, String, Vec};
use types::{
    Campaign, CampaignCancelledEvent, CampaignCreatedEvent, CampaignStatus, DataKey, GlobalStats,
    PayoutRecord, PayoutsDistributedEvent, VaultConfig, VaultError,
};

const MAX_FEE_BPS: u32 = 1_000; // 10% hard cap
const BPS_DENOMINATOR: i128 = 10_000;
const MAX_LIST_LIMIT: u32 = 100;

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

fn extend_persistent_ttl(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);
}

#[contract]
pub struct QuestaVault;

#[contractimpl]
impl QuestaVault {
    pub fn init(
        env: Env,
        admin: Address,
        treasury: Address,
        fee_bps: u32,
    ) -> Result<(), VaultError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(VaultError::AlreadyInitialized);
        }
        admin.require_auth();
        if fee_bps > MAX_FEE_BPS {
            return Err(VaultError::InvalidFee);
        }

        let config = VaultConfig {
            admin,
            treasury,
            fee_bps,
        };
        let stats = GlobalStats {
            total_campaigns: 0,
            total_winners_paid: 0,
            total_rewards_distributed: 0,
        };

        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::NextCampaignId, &1u64);
        env.storage().instance().set(&DataKey::Stats, &stats);
        extend_instance_ttl(&env);

        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_campaign(
        env: Env,
        creator: Address,
        operator: Address,
        title: String,
        category: String,
        token: Address,
        reward_pool: i128,
        duration_secs: u64,
        max_participants: u32,
    ) -> Result<u64, VaultError> {
        let config: VaultConfig = env
            .storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(VaultError::NotInitialized)?;

        creator.require_auth();

        if reward_pool <= 0 || duration_secs == 0 || max_participants == 0 {
            return Err(VaultError::InvalidAmount);
        }

        let fee = reward_pool
            .checked_mul(config.fee_bps as i128)
            .ok_or(VaultError::InvalidAmount)?
            / BPS_DENOMINATOR;

        let token_client = token::Client::new(&env, &token);
        let contract_addr = env.current_contract_address();
        token_client.transfer(&creator, &contract_addr, &reward_pool);
        if fee > 0 {
            token_client.transfer(&creator, &config.treasury, &fee);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextCampaignId)
            .unwrap_or(1);
        let next_id = id.checked_add(1).ok_or(VaultError::InvalidAmount)?;
        env.storage()
            .instance()
            .set(&DataKey::NextCampaignId, &next_id);

        let created_at = env.ledger().timestamp();
        let ends_at = created_at.saturating_add(duration_secs);

        let campaign = Campaign {
            id,
            creator: creator.clone(),
            operator: operator.clone(),
            title,
            category: category.clone(),
            token,
            reward_pool,
            max_participants,
            created_at,
            ends_at,
            status: CampaignStatus::Active,
            payout_reasoning_hash: None,
        };

        let campaign_key = DataKey::Campaign(id);
        env.storage().persistent().set(&campaign_key, &campaign);
        extend_persistent_ttl(&env, &campaign_key);

        let mut stats: GlobalStats =
            env.storage()
                .instance()
                .get(&DataKey::Stats)
                .unwrap_or(GlobalStats {
                    total_campaigns: 0,
                    total_winners_paid: 0,
                    total_rewards_distributed: 0,
                });
        stats.total_campaigns = stats.total_campaigns.saturating_add(1);
        env.storage().instance().set(&DataKey::Stats, &stats);
        extend_instance_ttl(&env);

        CampaignCreatedEvent {
            campaign_id: id,
            creator,
            operator,
            category,
            reward_pool,
        }
        .publish(&env);

        Ok(id)
    }

    pub fn distribute_payouts(
        env: Env,
        caller: Address,
        campaign_id: u64,
        recipients: Vec<(Address, i128)>,
        reasoning_hash: BytesN<32>,
    ) -> Result<(), VaultError> {
        if !env.storage().instance().has(&DataKey::Config) {
            return Err(VaultError::NotInitialized);
        }

        caller.require_auth();

        let campaign_key = DataKey::Campaign(campaign_id);
        let mut campaign: Campaign = env
            .storage()
            .persistent()
            .get(&campaign_key)
            .ok_or(VaultError::CampaignNotFound)?;

        if caller != campaign.creator && caller != campaign.operator {
            return Err(VaultError::Unauthorized);
        }

        match campaign.status {
            CampaignStatus::Active => {}
            CampaignStatus::Distributed => return Err(VaultError::AlreadyDistributed),
            CampaignStatus::Cancelled => return Err(VaultError::CampaignNotActive),
        }

        let mut seen: Map<Address, bool> = Map::new(&env);
        let mut payout_records: Vec<PayoutRecord> = Vec::new(&env);
        let mut total_paid: i128 = 0;

        for (recipient, amount) in recipients.iter() {
            if amount <= 0 {
                return Err(VaultError::InvalidAmount);
            }
            if seen.contains_key(recipient.clone()) {
                return Err(VaultError::DuplicateRecipient);
            }
            seen.set(recipient.clone(), true);

            total_paid = total_paid
                .checked_add(amount)
                .ok_or(VaultError::ExceedsPool)?;
            if total_paid > campaign.reward_pool {
                return Err(VaultError::ExceedsPool);
            }

            payout_records.push_back(PayoutRecord { recipient, amount });
        }

        let token_client = token::Client::new(&env, &campaign.token);
        let contract_addr = env.current_contract_address();

        for record in payout_records.iter() {
            token_client.transfer(&contract_addr, &record.recipient, &record.amount);
        }

        let remainder = campaign.reward_pool - total_paid;
        if remainder > 0 {
            token_client.transfer(&contract_addr, &campaign.creator, &remainder);
        }

        campaign.status = CampaignStatus::Distributed;
        campaign.payout_reasoning_hash = Some(reasoning_hash.clone());
        env.storage().persistent().set(&campaign_key, &campaign);
        extend_persistent_ttl(&env, &campaign_key);

        let payouts_key = DataKey::Payouts(campaign_id);
        env.storage().persistent().set(&payouts_key, &payout_records);
        extend_persistent_ttl(&env, &payouts_key);

        let mut stats: GlobalStats =
            env.storage()
                .instance()
                .get(&DataKey::Stats)
                .unwrap_or(GlobalStats {
                    total_campaigns: 0,
                    total_winners_paid: 0,
                    total_rewards_distributed: 0,
                });
        let recipients_count = recipients.len();
        stats.total_winners_paid = stats
            .total_winners_paid
            .saturating_add(recipients_count as u64);
        stats.total_rewards_distributed = stats
            .total_rewards_distributed
            .checked_add(total_paid)
            .ok_or(VaultError::InvalidAmount)?;
        env.storage().instance().set(&DataKey::Stats, &stats);
        extend_instance_ttl(&env);

        PayoutsDistributedEvent {
            campaign_id,
            recipients_count,
            total_paid,
            reasoning_hash,
        }
        .publish(&env);

        Ok(())
    }

    pub fn cancel_campaign(
        env: Env,
        creator: Address,
        campaign_id: u64,
    ) -> Result<(), VaultError> {
        if !env.storage().instance().has(&DataKey::Config) {
            return Err(VaultError::NotInitialized);
        }

        creator.require_auth();

        let campaign_key = DataKey::Campaign(campaign_id);
        let mut campaign: Campaign = env
            .storage()
            .persistent()
            .get(&campaign_key)
            .ok_or(VaultError::CampaignNotFound)?;

        if creator != campaign.creator {
            return Err(VaultError::Unauthorized);
        }

        match campaign.status {
            CampaignStatus::Active => {}
            CampaignStatus::Distributed => return Err(VaultError::AlreadyDistributed),
            CampaignStatus::Cancelled => return Err(VaultError::CampaignNotActive),
        }

        let token_client = token::Client::new(&env, &campaign.token);
        let contract_addr = env.current_contract_address();
        token_client.transfer(&contract_addr, &campaign.creator, &campaign.reward_pool);

        campaign.status = CampaignStatus::Cancelled;
        env.storage().persistent().set(&campaign_key, &campaign);
        extend_persistent_ttl(&env, &campaign_key);
        extend_instance_ttl(&env);

        CampaignCancelledEvent {
            campaign_id,
            creator,
            refunded: campaign.reward_pool,
        }
        .publish(&env);

        Ok(())
    }

    pub fn get_campaign(env: Env, campaign_id: u64) -> Result<Campaign, VaultError> {
        env.storage()
            .persistent()
            .get(&DataKey::Campaign(campaign_id))
            .ok_or(VaultError::CampaignNotFound)
    }

    pub fn list_campaigns(env: Env, start_after: u64, limit: u32) -> Vec<Campaign> {
        let mut results: Vec<Campaign> = Vec::new(&env);
        if limit == 0 {
            return results;
        }
        let capped_limit = limit.min(MAX_LIST_LIMIT);
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextCampaignId)
            .unwrap_or(1);

        let mut id = start_after.saturating_add(1);
        while id < next_id && results.len() < capped_limit {
            if let Some(campaign) = env.storage().persistent().get(&DataKey::Campaign(id)) {
                results.push_back(campaign);
            }
            id = match id.checked_add(1) {
                Some(next) => next,
                None => break,
            };
        }
        results
    }

    pub fn get_payouts(env: Env, campaign_id: u64) -> Vec<PayoutRecord> {
        env.storage()
            .persistent()
            .get(&DataKey::Payouts(campaign_id))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_stats(env: Env) -> GlobalStats {
        env.storage()
            .instance()
            .get(&DataKey::Stats)
            .unwrap_or(GlobalStats {
                total_campaigns: 0,
                total_winners_paid: 0,
                total_rewards_distributed: 0,
            })
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Events as _},
        token::{Client as TokenClient, StellarAssetClient},
        vec, Address, BytesN, Env, String,
    };
    use types::CampaignStatus;

    const XLM: i128 = 10_000_000; // 1 XLM = 10^7 stroops

    fn setup(fee_bps: u32) -> (
        Env,
        Address,
        Address,
        Address,
        Address,
        Address,
        Address,
    ) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let creator = Address::generate(&env);
        let operator = Address::generate(&env);

        let token_admin_addr = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(token_admin_addr);
        let token_id = sac.address();

        let vault_id = env.register(QuestaVault, ());
        let client = QuestaVaultClient::new(&env, &vault_id);
        client.init(&admin, &treasury, &fee_bps);

        let sac_admin = StellarAssetClient::new(&env, &token_id);
        sac_admin.mint(&creator, &(1_000 * XLM));

        (env, vault_id, token_id, admin, treasury, creator, operator)
    }

    fn dummy_hash(env: &Env, seed: u8) -> BytesN<32> {
        BytesN::from_array(env, &[seed; 32])
    }

    #[test]
    fn test_create_campaign_escrows_pool_with_zero_fee() {
        let (env, vault_id, token_id, _admin, treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);
        let token = TokenClient::new(&env, &token_id);

        let pool = 100 * XLM;
        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Stellar Build Sprint"),
            &String::from_str(&env, "hackathon"),
            &token_id,
            &pool,
            &86_400,
            &50,
        );

        assert_eq!(id, 1);
        assert_eq!(token.balance(&vault_id), pool);
        assert_eq!(token.balance(&treasury), 0);
        assert_eq!(token.balance(&creator), 900 * XLM);

        let stats = client.get_stats();
        assert_eq!(stats.total_campaigns, 1);
        assert_eq!(stats.total_winners_paid, 0);
        assert_eq!(stats.total_rewards_distributed, 0);

        let campaign = client.get_campaign(&id);
        assert_eq!(campaign.id, 1);
        assert_eq!(campaign.reward_pool, pool);
        assert_eq!(campaign.status, CampaignStatus::Active);
        assert_eq!(campaign.payout_reasoning_hash, None);

        let listed = client.list_campaigns(&0, &10);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed.get(0).unwrap().id, 1);
    }

    #[test]
    fn test_distribute_payouts_equal_verified_only_excludes_spammer() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);
        let token = TokenClient::new(&env, &token_id);

        let pool = 100 * XLM;
        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Verified Social Quest"),
            &String::from_str(&env, "social"),
            &token_id,
            &pool,
            &86_400,
            &10,
        );

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let spammer = Address::generate(&env);
        let hash = dummy_hash(&env, 0xAB);

        let recipients = vec![&env, (alice.clone(), 50 * XLM), (bob.clone(), 50 * XLM)];
        client.distribute_payouts(&operator, &id, &recipients, &hash);

        // Verify the payouts_distributed event was emitted immediately by distribute_payouts
        let vault_events = env.events().all().filter_by_contract(&vault_id);
        let expected_event = PayoutsDistributedEvent {
            campaign_id: id,
            recipients_count: 2,
            total_paid: 100 * XLM,
            reasoning_hash: hash.clone(),
        };
        assert_eq!(
            vault_events.events(),
            &[soroban_sdk::Event::to_xdr(&expected_event, &env, &vault_id)]
        );

        assert_eq!(token.balance(&alice), 50 * XLM);
        assert_eq!(token.balance(&bob), 50 * XLM);
        assert_eq!(token.balance(&spammer), 0);
        assert_eq!(token.balance(&vault_id), 0);

        let campaign = client.get_campaign(&id);
        assert_eq!(campaign.status, CampaignStatus::Distributed);
        assert_eq!(campaign.payout_reasoning_hash, Some(hash));

        let payouts = client.get_payouts(&id);
        assert_eq!(payouts.len(), 2);

        let stats = client.get_stats();
        assert_eq!(stats.total_winners_paid, 2);
        assert_eq!(stats.total_rewards_distributed, 100 * XLM);
    }

    #[test]
    fn test_distribute_payouts_ranked_tiers_and_remainder_refund() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);
        let token = TokenClient::new(&env, &token_id);

        let pool = 100 * XLM;
        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Hackathon Track"),
            &String::from_str(&env, "hackathon"),
            &token_id,
            &pool,
            &86_400,
            &20,
        );
        let creator_balance_after_create = token.balance(&creator);

        let first = Address::generate(&env);
        let second = Address::generate(&env);
        let third = Address::generate(&env);
        let hash = dummy_hash(&env, 0xCD);

        let recipients = vec![
            &env,
            (first.clone(), 50 * XLM),
            (second.clone(), 30 * XLM),
            (third.clone(), 15 * XLM),
        ];
        client.distribute_payouts(&operator, &id, &recipients, &hash);

        assert_eq!(token.balance(&first), 50 * XLM);
        assert_eq!(token.balance(&second), 30 * XLM);
        assert_eq!(token.balance(&third), 15 * XLM);
        assert_eq!(token.balance(&creator), creator_balance_after_create + 5 * XLM);
        assert_eq!(token.balance(&vault_id), 0);

        let stats = client.get_stats();
        assert_eq!(stats.total_winners_paid, 3);
        assert_eq!(stats.total_rewards_distributed, 95 * XLM);
    }

    #[test]
    fn test_distribute_payouts_empty_recipients_refunds_creator() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);
        let token = TokenClient::new(&env, &token_id);

        let pool = 100 * XLM;
        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "All Spam Quest"),
            &String::from_str(&env, "irl"),
            &token_id,
            &pool,
            &86_400,
            &10,
        );

        let hash = dummy_hash(&env, 0xEF);
        let empty: Vec<(Address, i128)> = vec![&env];
        client.distribute_payouts(&operator, &id, &empty, &hash);

        assert_eq!(token.balance(&creator), 1_000 * XLM);
        assert_eq!(token.balance(&vault_id), 0);

        let campaign = client.get_campaign(&id);
        assert_eq!(campaign.status, CampaignStatus::Distributed);
        assert_eq!(campaign.payout_reasoning_hash, Some(hash));

        let payouts = client.get_payouts(&id);
        assert_eq!(payouts.len(), 0);

        let stats = client.get_stats();
        assert_eq!(stats.total_winners_paid, 0);
        assert_eq!(stats.total_rewards_distributed, 0);
    }

    #[test]
    fn test_distribute_rejects_duplicate_recipient() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);

        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Dup Guard"),
            &String::from_str(&env, "contest"),
            &token_id,
            &(100 * XLM),
            &86_400,
            &10,
        );

        let alice = Address::generate(&env);
        let recipients = vec![&env, (alice.clone(), 20 * XLM), (alice, 20 * XLM)];
        let res = client.try_distribute_payouts(&operator, &id, &recipients, &dummy_hash(&env, 1));
        assert_eq!(res, Err(Ok(VaultError::DuplicateRecipient)));
    }

    #[test]
    fn test_distribute_rejects_zero_amount_and_over_pool() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);

        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Bounds Guard"),
            &String::from_str(&env, "social"),
            &token_id,
            &(100 * XLM),
            &86_400,
            &10,
        );

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        let zero_recipients = vec![&env, (alice.clone(), 0)];
        let res_zero =
            client.try_distribute_payouts(&operator, &id, &zero_recipients, &dummy_hash(&env, 2));
        assert_eq!(res_zero, Err(Ok(VaultError::InvalidAmount)));

        let negative_recipients = vec![&env, (alice.clone(), -5 * XLM)];
        let res_neg = client.try_distribute_payouts(
            &operator,
            &id,
            &negative_recipients,
            &dummy_hash(&env, 3),
        );
        assert_eq!(res_neg, Err(Ok(VaultError::InvalidAmount)));

        let over_pool = vec![&env, (alice, 60 * XLM), (bob, 50 * XLM)];
        let res_over =
            client.try_distribute_payouts(&operator, &id, &over_pool, &dummy_hash(&env, 4));
        assert_eq!(res_over, Err(Ok(VaultError::ExceedsPool)));
    }

    #[test]
    fn test_distribute_rejects_unauthorized_and_double_distribute() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);

        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Auth & Idempotency"),
            &String::from_str(&env, "hackathon"),
            &token_id,
            &(100 * XLM),
            &86_400,
            &10,
        );

        let random_user = Address::generate(&env);
        let alice = Address::generate(&env);
        let recipients = vec![&env, (alice, 100 * XLM)];

        let res_unauth = client.try_distribute_payouts(
            &random_user,
            &id,
            &recipients,
            &dummy_hash(&env, 5),
        );
        assert_eq!(res_unauth, Err(Ok(VaultError::Unauthorized)));

        client.distribute_payouts(&operator, &id, &recipients, &dummy_hash(&env, 6));

        let res_double =
            client.try_distribute_payouts(&operator, &id, &recipients, &dummy_hash(&env, 7));
        assert_eq!(res_double, Err(Ok(VaultError::AlreadyDistributed)));
    }

    #[test]
    fn test_cancel_campaign_refunds_creator() {
        let (env, vault_id, token_id, _admin, _treasury, creator, operator) = setup(0);
        let client = QuestaVaultClient::new(&env, &vault_id);
        let token = TokenClient::new(&env, &token_id);

        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Cancellable Campaign"),
            &String::from_str(&env, "irl"),
            &token_id,
            &(100 * XLM),
            &86_400,
            &10,
        );
        assert_eq!(token.balance(&creator), 900 * XLM);
        assert_eq!(token.balance(&vault_id), 100 * XLM);

        client.cancel_campaign(&creator, &id);

        assert_eq!(token.balance(&creator), 1_000 * XLM);
        assert_eq!(token.balance(&vault_id), 0);
        assert_eq!(client.get_campaign(&id).status, CampaignStatus::Cancelled);

        let alice = Address::generate(&env);
        let recipients = vec![&env, (alice, 50 * XLM)];
        let res =
            client.try_distribute_payouts(&operator, &id, &recipients, &dummy_hash(&env, 8));
        assert_eq!(res, Err(Ok(VaultError::CampaignNotActive)));
    }

    #[test]
    fn test_configurable_fee_bps_routes_to_treasury() {
        let (env, vault_id, token_id, _admin, treasury, creator, operator) = setup(500); // 5%
        let client = QuestaVaultClient::new(&env, &vault_id);
        let token = TokenClient::new(&env, &token_id);

        let pool = 100 * XLM;
        let id = client.create_campaign(
            &creator,
            &operator,
            &String::from_str(&env, "Fee-Enabled Campaign"),
            &String::from_str(&env, "contest"),
            &token_id,
            &pool,
            &86_400,
            &25,
        );

        assert_eq!(id, 1);
        assert_eq!(token.balance(&vault_id), 100 * XLM);
        assert_eq!(token.balance(&treasury), 5 * XLM);
        assert_eq!(token.balance(&creator), 895 * XLM);
    }
}
