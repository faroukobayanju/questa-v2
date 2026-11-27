use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub admin: Address,
    pub treasury: Address,
    pub fee_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CampaignStatus {
    Active,
    Distributed,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Campaign {
    pub id: u64,
    pub creator: Address,
    pub operator: Address,
    pub title: String,
    pub category: String,
    pub token: Address,
    pub reward_pool: i128,
    pub max_participants: u32,
    pub created_at: u64,
    pub ends_at: u64,
    pub status: CampaignStatus,
    pub payout_reasoning_hash: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutRecord {
    pub recipient: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GlobalStats {
    pub total_campaigns: u64,
    pub total_winners_paid: u64,
    pub total_rewards_distributed: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    NextCampaignId,
    Stats,
    Campaign(u64),
    Payouts(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    InvalidFee = 4,
    CampaignNotFound = 5,
    CampaignNotActive = 6,
    AlreadyDistributed = 7,
    Unauthorized = 8,
    DuplicateRecipient = 9,
    ExceedsPool = 10,
}

#[contractevent(topics = ["campaign_created"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CampaignCreatedEvent {
    #[topic]
    pub campaign_id: u64,
    pub creator: Address,
    pub operator: Address,
    pub category: String,
    pub reward_pool: i128,
}

#[contractevent(topics = ["payouts_distributed"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutsDistributedEvent {
    #[topic]
    pub campaign_id: u64,
    pub recipients_count: u32,
    pub total_paid: i128,
    pub reasoning_hash: BytesN<32>,
}

#[contractevent(topics = ["campaign_cancelled"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CampaignCancelledEvent {
    #[topic]
    pub campaign_id: u64,
    pub creator: Address,
    pub refunded: i128,
}
