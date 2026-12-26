use crate::errors::CypherMedError;
use crate::state::*;
use anchor_lang::prelude::*;

/// Create or initialize an emergency profile for a patient
/// This stores metadata for encrypted data accessible during break-glass emergencies
pub fn create_emergency_profile(
    ctx: Context<CreateEmergencyProfile>,
    encrypted_profile_hash: [u8; 32],
    version: u16,
    primary_physician: Option<Pubkey>,
    insurance_info_hash: Option<String>,
) -> Result<()> {
    let patient = &ctx.accounts.patient;
    let profile = &mut ctx.accounts.emergency_profile;
    let clock = Clock::get()?;

    // Verify patient is active
    require!(patient.is_active, CypherMedError::PatientInactive);

    if let Some(ref h) = insurance_info_hash {
        require!(
            h.len() <= EmergencyProfile::MAX_INSURANCE_HASH_LEN,
            CypherMedError::DataHashTooLong
        );
    }

    profile.patient = patient.key();
    profile.encrypted_profile_hash = encrypted_profile_hash;
    profile.version = version;
    profile.primary_physician = primary_physician;
    profile.insurance_info_hash = insurance_info_hash;
    profile.updated_at = clock.unix_timestamp;
    profile.bump = ctx.bumps.emergency_profile;

    msg!("Emergency profile created for patient: {}", patient.key());

    emit!(EmergencyProfileCreatedEvent {
        patient: patient.key(),
        authority: ctx.accounts.authority.key(),
        timestamp: clock.unix_timestamp,
        version,
    });

    Ok(())
}

/// Update an existing emergency profile
pub fn update_emergency_profile(
    ctx: Context<UpdateEmergencyProfile>,
    encrypted_profile_hash: [u8; 32],
    version: u16,
    primary_physician: Option<Pubkey>,
    insurance_info_hash: Option<String>,
) -> Result<()> {
    let patient = &ctx.accounts.patient;
    let profile = &mut ctx.accounts.emergency_profile;
    let clock = Clock::get()?;

    require!(patient.is_active, CypherMedError::PatientInactive);
    profile.encrypted_profile_hash = encrypted_profile_hash;
    profile.version = version;
    if primary_physician.is_some() {
        profile.primary_physician = primary_physician;
    }

    if let Some(ref h) = insurance_info_hash {
        require!(
            h.len() <= EmergencyProfile::MAX_INSURANCE_HASH_LEN,
            CypherMedError::DataHashTooLong
        );
        profile.insurance_info_hash = Some(h.clone());
    }
    profile.updated_at = clock.unix_timestamp;

    msg!("Emergency profile updated for patient: {}", patient.key());

    emit!(EmergencyProfileUpdatedEvent {
        patient: patient.key(),
        authority: ctx.accounts.authority.key(),
        timestamp: clock.unix_timestamp,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct CreateEmergencyProfile<'info> {
    #[account(
        seeds = [b"patient", authority.key().as_ref()],
        bump = patient.bump,
        has_one = authority @ CypherMedError::Unauthorized
    )]
    pub patient: Account<'info, Patient>,

    #[account(
        init,
        payer = authority,
        space = EmergencyProfile::LEN,
        seeds = [b"emergency_profile", patient.key().as_ref()],
        bump
    )]
    pub emergency_profile: Account<'info, EmergencyProfile>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateEmergencyProfile<'info> {
    #[account(
        seeds = [b"patient", authority.key().as_ref()],
        bump = patient.bump,
        has_one = authority @ CypherMedError::Unauthorized
    )]
    pub patient: Account<'info, Patient>,

    #[account(
        mut,
        seeds = [b"emergency_profile", patient.key().as_ref()],
        bump = emergency_profile.bump,
    )]
    pub emergency_profile: Account<'info, EmergencyProfile>,

    pub authority: Signer<'info>,
}

#[event]
pub struct EmergencyProfileCreatedEvent {
    pub patient: Pubkey,
    pub authority: Pubkey,
    pub timestamp: i64,
    pub version: u16,
}

#[event]
pub struct EmergencyProfileUpdatedEvent {
    pub patient: Pubkey,
    pub authority: Pubkey,
    pub timestamp: i64,
}
