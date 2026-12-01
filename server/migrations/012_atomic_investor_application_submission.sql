CREATE OR REPLACE FUNCTION portal.submit_investor_application(p JSONB)
RETURNS TABLE(id BIGINT, status TEXT, created_at TIMESTAMPTZ)
LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY
  INSERT INTO investor_applications (
    clerk_user_id, first_name, last_name, email, phone, country_of_residence, postal_code,
    referral_source, linkedin_url, investor_type, investment_vehicle, accredited_status,
    qualified_purchaser_status, investment_horizon, risk_comfort, investment_experience,
    liquid_worth_range, privacy_notice_accepted, privacy_notice_accepted_at,
    institution_name, institution_people_count, representative_title, representative_phone
  ) VALUES (
    p->>'clerkUserId', p->>'firstName', p->>'lastName', p->>'email', p->>'phone',
    p->>'countryOfResidence', p->>'postalCode', p->>'referralSource', p->>'linkedInUrl',
    p->>'investorType', p->>'investmentVehicle', p->>'accreditedStatus',
    p->>'qualifiedPurchaserStatus', p->>'investmentHorizon', p->>'riskComfort',
    p->>'investmentExperience', p->>'liquidWorthRange', (p->>'privacyAccepted')::BOOLEAN, NOW(),
    p->>'institutionName', (p->>'institutionPeopleCount')::INTEGER,
    p->>'representativeTitle', p->>'representativePhone'
  )
  ON CONFLICT (clerk_user_id) DO UPDATE SET
    first_name=EXCLUDED.first_name, last_name=EXCLUDED.last_name, email=EXCLUDED.email,
    phone=EXCLUDED.phone, country_of_residence=EXCLUDED.country_of_residence,
    postal_code=EXCLUDED.postal_code, referral_source=EXCLUDED.referral_source,
    linkedin_url=EXCLUDED.linkedin_url, investor_type=EXCLUDED.investor_type,
    investment_vehicle=EXCLUDED.investment_vehicle, accredited_status=EXCLUDED.accredited_status,
    qualified_purchaser_status=EXCLUDED.qualified_purchaser_status,
    investment_horizon=EXCLUDED.investment_horizon, risk_comfort=EXCLUDED.risk_comfort,
    investment_experience=EXCLUDED.investment_experience, liquid_worth_range=EXCLUDED.liquid_worth_range,
    privacy_notice_accepted=EXCLUDED.privacy_notice_accepted, privacy_notice_accepted_at=NOW(),
    institution_name=EXCLUDED.institution_name, institution_people_count=EXCLUDED.institution_people_count,
    representative_title=EXCLUDED.representative_title, representative_phone=EXCLUDED.representative_phone,
    status='pending', admin_note=NULL, reviewed_by_clerk_user_id=NULL, reviewed_at=NULL, updated_at=NOW()
  WHERE investor_applications.status='rejected'
  RETURNING investor_applications.id, investor_applications.status, investor_applications.created_at;

  IF NOT FOUND THEN
    RETURN QUERY SELECT a.id, a.status, a.created_at
    FROM investor_applications a WHERE a.clerk_user_id=p->>'clerkUserId';
  END IF;
END;
$$;
