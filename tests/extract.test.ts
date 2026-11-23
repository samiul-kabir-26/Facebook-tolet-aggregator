import { describe, expect, it } from 'vitest';
import {
  extract,
  extractBedrooms,
  extractFeatures,
  extractListingTypes,
  extractPrice,
  extractTenant,
} from '../src/filter/extract.js';
import { normalizeText as n } from '../src/filter/normalize.js';
import { exampleCriteria } from './helpers.js';

describe('price', () => {
  it.each([
    ['rent 15000', 15000],
    ['rent: 15,000', 15000],
    ['15k', 15000],
    ['15 k per month', 15000],
    ['15000/-', 15000],
    ['15000 tk', 15000],
    ['tk 15000', 15000],
    ['৳15000', 15000],
    ['15000 taka', 15000],
    ['ভাড়া 15000', 15000],
    ['15000 টাকা', 15000],
    ['১৫,০০০ টাকা', 15000],
    ['ভাড়া ১২০০০/-', 12000],
    ['১০ হাজার টাকা', 10000],
  ])('%s → %d', (text, want) => {
    expect(extractPrice(n(text))).toBe(want);
  });

  it('rejects phone numbers', () => {
    expect(extractPrice(n('call 01712345678'))).toBeNull();
    expect(extractPrice(n('contact 01712-345678, rent 9000'))).toBe(9000);
    expect(extractPrice(n('+8801812345678'))).toBeNull();
  });
  it('rejects advance and service charge amounts', () => {
    expect(extractPrice(n('rent 8000, advance 16000'))).toBe(8000);
    expect(extractPrice(n('advance 20000 tk, rent 10000 tk'))).toBe(10000);
    expect(extractPrice(n('ভাড়া ৮০০০ টাকা, অগ্রিম ২ মাসের ১৬০০০'))).toBe(8000);
    expect(extractPrice(n('service charge 3000'))).toBeNull();
  });
  it('rejects sqft and years', () => {
    expect(extractPrice(n('1250 sqft flat, rent 25000'))).toBe(25000);
    expect(extractPrice(n('available from january 2026'))).toBeNull();
  });
  it('returns null without a candidate', () => {
    expect(extractPrice(n('single room available'))).toBeNull();
  });
});

describe('bedrooms', () => {
  it.each([
    ['2 bed 2 bath', 2],
    ['3 bedroom flat', 3],
    ['2bhk', 2],
    ['1 room', 1],
    ['single room for rent', 1],
    ['two bed flat', 2],
    ['৩ রুম', 3],
    ['২টি রুম', 2],
    ['একটি রুম ভাড়া', 1],
    ['সিঙ্গেল রুম', 1],
  ])('%s → %d', (text, want) => {
    expect(extractBedrooms(n(text))).toBe(want);
  });
  it('takes the smallest count for sublets', () => {
    const t = n('3 bed flat er 1 room sublet');
    expect(extractBedrooms(t, extractListingTypes(t))).toBe(1);
  });
});

describe('areas', () => {
  const c = exampleCriteria();
  it('matches Latin aliases with word boundaries', () => {
    expect(extract(n('Room at West Rajabazar'), c).areas).toEqual(['Rajabazar']);
    expect(extract(n('near farm gate'), c).areas).toEqual(['Farmgate']);
    expect(extract(n('panthopath'), c).areas).toEqual(['Panthapath']);
  });
  it('matches Bangla aliases', () => {
    expect(extract(n('পান্থপথে রুম'), c).areas).toEqual(['Panthapath']);
  });
  it('reports other Dhaka areas separately', () => {
    const ex = extract(n('Mirpur 10 room'), c);
    expect(ex.areas).toEqual([]);
    expect(ex.otherAreas).toEqual(['Mirpur']);
  });
});

describe('tenant type', () => {
  it('detects bachelor and family', () => {
    expect(extractTenant(n('Bachelor/Family')).tenantTypes).toEqual(['family', 'bachelor']);
    expect(extractTenant(n('ব্যাচেলরদের জন্য')).tenantTypes).toEqual(['bachelor']);
    expect(extractTenant(n('ছাত্রদের জন্য')).tenantTypes).toEqual(['bachelor']);
  });
  it('handles family-only and bachelor negation', () => {
    expect(extractTenant(n('Only family, no bachelor')).tenantTypes).toEqual(['family']);
    expect(extractTenant(n('ব্যাচেলর ভাড়া দেওয়া হবে না')).tenantTypes).toEqual([]);
  });
  it('does not mistake মেসেজ for mess', () => {
    expect(extractTenant(n('মেসেজ দিন')).tenantTypes).toEqual([]);
  });
  it('detects gender restrictions', () => {
    expect(extractTenant(n('female only')).genders).toEqual(['female']);
    expect(extractTenant(n('ছাত্রীদের জন্য')).genders).toEqual(['female']);
    expect(extractTenant(n('ছাত্রদের জন্য')).genders).toEqual(['male']);
  });
});

describe('features', () => {
  it.each([
    ['attached bath', true],
    ['room with attached bathroom', true],
    ['1 room with bath', true],
    ['এটাচ বাথ', true],
    ['এটাচড টয়লেট', true],
    ['কমন বাথ', false],
    ['common bathroom', false],
    ['nice room', null],
  ])('attachedBath: %s → %s', (text, want) => {
    expect(extractFeatures(n(text)).attachedBath).toBe(want);
  });
  it.each([
    ['with balcony', true],
    ['বারান্দা আছে', true],
    ['বেলকনি সহ', true],
    ['no balcony', false],
    ['বারান্দা নেই', false],
    ['room', null],
  ])('balcony: %s → %s', (text, want) => {
    expect(extractFeatures(n(text)).balcony).toBe(want);
  });
});

describe('listing types', () => {
  it('detects seat / sublet / room / flat', () => {
    expect(extractListingTypes(n('সিট ভাড়া'))).toEqual(['seat']);
    expect(extractListingTypes(n('sublet room'))).toEqual(['sublet', 'room']);
    expect(extractListingTypes(n('3 bedroom flat'))).toEqual(['flat']);
    expect(extractListingTypes(n('সিটি ব্যাংকের পাশে'))).toEqual([]);
  });
});

describe('seeker detection', () => {
  const c = exampleCriteria();
  it('flags seekers', () => {
    expect(extract(n('Looking for a room near Farmgate'), c).isSeeker).toBe(true);
    expect(extract(n('রুম খুঁজছি'), c).isSeeker).toBe(true);
  });
  it('does not flag "bachelor wanted" offers', () => {
    expect(extract(n('To-let, bachelor wanted, room available'), c).isSeeker).toBe(false);
  });
});

describe('Bangla and Banglish', () => {
  it.each([
    ['ভাড়া সাড়ে ছয় হাজার টাকা', 6500],
    ['দশ হাজার টাকা', 10000],
    ['ভাড়া দেড় হাজার', null], // 1500 is below the plausible-rent floor
    ['ভাড়াঃ ৬ হাজার ৫০০ টাকা', 6500],
    ['ভাড়া ৬৫০০/=', 6500],
    ['vara 7000/= only', 7000],
    ['bhara 8 hajar', 8000],
    ['পনেরো হাজার টাকা ভাড়া, অগ্রিম দুই মাস', 15000],
  ])('price: %s → %s', (text, want) => {
    expect(extractPrice(n(text))).toBe(want);
  });

  it.each([
    ['1ta room', 1],
    ['ekta room bhara', 1],
    ['duita room', 2],
    ['রুম ১টি', 1],
    ['বেড রুম ২টি', 2],
    ['bedroom: 3', 3],
  ])('rooms: %s → %d', (text, want) => {
    expect(extractBedrooms(n(text))).toBe(want);
  });

  it('does not read a rent as a room count', () => {
    expect(extractBedrooms(n('room 7000 tk'))).toBeNull();
  });

  it.each([
    ['atach bath ase', true],
    ['attachd bathroom', true],
    ['এ্যাটাস্ট বাথরুম', true],
    ['এটাচ্‌ড টয়লেট', true],
    ['লাগোয়া বাথরুম', true],
  ])('attached bath: %s', (text, want) => {
    expect(extractFeatures(n(text)).attachedBath).toBe(want);
  });

  it.each([
    ['belkoni ase', true],
    ['বেলকুনী সহ', true],
    ['baranda nai', false],
    ['বারান্দা নাই', false],
  ])('balcony: %s → %s', (text, want) => {
    expect(extractFeatures(n(text)).balcony).toBe(want);
  });

  it('folds spelling variants (chandrabindu, long vowels)', () => {
    expect(n('খুঁজছি')).toBe(n('খুজছি'));
    expect(n('চাকুরীজীবি')).toBe(n('চাকুরিজিবি'));
    expect(extractTenant(n('চাকরীজীবি ব্যাচেলর')).tenantTypes).toEqual(['bachelor']);
  });

  it('treats "X প্রয়োজন" correctly', () => {
    const c = exampleCriteria();
    expect(extract(n('একটি রুম প্রয়োজন'), c).isSeeker).toBe(true);
    expect(extract(n('রুম ভাড়া হবে, ব্যাচেলর প্রয়োজন'), c).isSeeker).toBe(false);
  });
});
