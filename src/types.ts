export interface RawPost {
  id: string;
  groupUrl: string;
  groupName: string;
  author: string | null;
  permalink: string | null;
  text: string;
  postedAt: Date | null;
  rawTimestamp: string | null;
  imageCount: number;
  dateUnknown: boolean;
}

export type TenantType = 'family' | 'bachelor';
export type Gender = 'male' | 'female';
export type ListingType = 'room' | 'sublet' | 'seat' | 'flat';
export type FeatureName = 'attachedBath' | 'balcony';

export const TENANT_TYPES = ['family', 'bachelor'] as const;
export const GENDERS = ['male', 'female'] as const;
export const LISTING_TYPES = ['room', 'sublet', 'seat', 'flat'] as const;
export const FEATURE_NAMES = ['attachedBath', 'balcony'] as const;

/** true = mentioned as present, false = mentioned as absent, null = not mentioned. */
export type FeatureFlags = Record<FeatureName, boolean | null>;

export interface Extracted {
  price: number | null;
  bedrooms: number | null;
  /** Canonical names of configured areas found in the text. */
  areas: string[];
  /** Canonical names of known Dhaka areas that are NOT configured. */
  otherAreas: string[];
  tenantTypes: TenantType[];
  genders: Gender[];
  listingTypes: ListingType[];
  features: FeatureFlags;
  isSeeker: boolean;
  includeHits: number;
}

export interface Evaluation {
  matched: boolean;
  score: number;
  /** Why it was dropped (empty when matched). */
  dropReason: string | null;
}
