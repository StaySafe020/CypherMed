use anchor_lang::prelude::*;

/// Emergency profile metadata for encrypted data accessed during emergencies
#[account]
pub struct EmergencyProfile {
    pub patient: Pubkey,
    pub encrypted_profile_hash: [u8; 32],
    pub version: u16,
    pub primary_physician: Option<Pubkey>,
    pub insurance_info_hash: Option<String>,
    pub updated_at: i64,
    pub bump: u8,
}

impl EmergencyProfile {
    pub const LEN: usize = 8 + 32 + 2 + (1 + 32) + (1 + 4 + 64) + 8 + 1;
    pub const MAX_INSURANCE_HASH_LEN: usize = 64;
}

/// Emergency severity classification
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum EmergencySeverity {
    /// Life-threatening - immediate access required
    Critical,
    /// Serious but not immediately life-threatening
    Urgent,
    /// Standard emergency - can wait briefly
    Standard,
}
