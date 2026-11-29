import { Character } from '../../../src/shared/gameData/Character';
import type { Relative } from '../../../src/shared/gameData/GameData';

function makeAi(): Character {
    const c = new Character(new Array(27).fill(''));
    c.id = 2000; c.shortName = 'Duke AI'; c.fullName = 'Duke AI the Wise';
    c.stress = { value: 42, level: 'Stressed', progress: 30 };
    c.legitimacy = { value: 55, level: 3, type: 'Feudal Legacy', powerfulVassalExpectation: '40', vassalExpectation: '35', liegeExpectation: '50' };
    c.incomeGold = 250; c.incomeBalance = 3.25; c.incomeBreakdown = 'Gold from domains: 4.5; Taxes: -1.25';
    c.treasuryAmount = 500; c.treasuryTooltip = 'Treasury: 500 gold';
    c.vassalLeviesTotal = 1200; c.domainLevyHoldings = [400, 450]; c.theocraticLeaseLevies = 100;
    c.maaRegiments = [{ name: 'Armored Footmen', isPersonal: true, menAlive: 120 }];
    c.laws = ['Crown Authority III', 'High Tax'];
    c.personaNumbers = { boldness: 40, compassion: 10, energy: 60, greed: 70, honor: 50, rationality: 45, sociability: 30, vengefulness: 20, zeal: 55 };
    c.knownSecrets = [{
        name: 'Murdered Father', desc: 'He murdered his father.', category: 'Murder', type: 'secret_murder',
        ownerId: 3000, ownerName: 'Count Bad', targetId: 3000, targetName: 'Count Bad',
        isCriminal: true, spent: false, canBeExposed: true, otherKnowers: [{ id: 4000, name: 'Bishop Curious' }]
    }];
    c.modifiers = [{ id: 'mod_wounded', name: 'Wounded', desc: 'This character is wounded.' }];
    return c;
}

describe('getExtendedFactsDescription', () => {
    it('renders all populated sections', () => {
        const text = makeAi().getExtendedFactsDescription();
        expect(text).toContain('Stress: 42 (Stressed, 30%)');
        expect(text).toContain('Legitimacy: 55');
        expect(text).toContain('powerful vassals expect 40');
        expect(text).toContain('monthly balance 3.25');
        expect(text).toContain('domain levies 850');   // 400+450 求和
        expect(text).toContain('Armored Footmen (personal, 120)');
        expect(text).toContain('Laws: Crown Authority III; High Tax');
        expect(text).toContain('boldness 40');
        expect(text).toContain('Known secrets:');
        expect(text).toContain('owned by Count Bad');
        expect(text).toContain('Notable modifiers: Wounded');
    });

    it('returns empty string when nothing is set', () => {
        const bare = new Character(new Array(27).fill(''));
        expect(bare.getExtendedFactsDescription()).toBe('');
    });

    it('respects token budget (chars/4 estimate)', () => {
        const c = makeAi();
        const text = c.getExtendedFactsDescription(20); // 极小预算
        expect(Math.ceil(text.length / 4)).toBeLessThanOrEqual(24); // 允许单节粒度误差
        expect(text.length).toBeGreaterThan(0);
    });

    it('omits non-finite numbers instead of rendering NaN', () => {
        const c = makeAi();
        c.stress = { value: NaN, level: 'Broken', progress: NaN };
        (c.personaNumbers as any).honor = NaN;
        const text = c.getExtendedFactsDescription();
        expect(text).not.toContain('NaN');
        expect(text).toContain('Stress'); // 其余节不受影响
    });

    it('omits legitimacy level when non-finite and renders stress without empty level', () => {
        const c = makeAi();
        c.stress = { value: 42, level: '', progress: NaN };
        c.legitimacy = { value: 55, level: NaN, type: 'Feudal Legacy' };
        const text = c.getExtendedFactsDescription();
        expect(text.split('\n')).toContain('Stress: 42');
        expect(text).toContain('Legitimacy: 55 (Feudal Legacy)');
        expect(text).not.toContain('level');
    });

    it('caps long list sections and reports overflow', () => {
        const c = makeAi();
        c.maaRegiments = Array.from({ length: 12 }, (_, i) => ({ name: `Reg ${i}`, isPersonal: false, menAlive: 10 }));
        let text = c.getExtendedFactsDescription();
        expect(text).toContain('Reg 7');
        expect(text).not.toContain('Reg 8');
        expect(text).toContain('+4 more');
        c.modifiers = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}`, name: `Mod ${i}`, desc: '' }));
        text = c.getExtendedFactsDescription();
        expect(text).toContain('+5 more');
        expect(text).not.toContain('Mod 20');
    });
});

describe('getRelativesDescription', () => {
    function makeRelative(overrides: Partial<Relative>): Relative {
        return {
            id: 1,
            name: 'Rel',
            relationship: 'Child',
            sheHe: undefined,
            isDeceased: false,
            traits: [],
            partners: [],
            ...overrides
        };
    }

    function makeCharWithRelatives(relatives: Relative[]): Character {
        const c = new Character(new Array(27).fill(''));
        c.relatives = relatives;
        return c;
    }

    it('renders gendered child nouns from pronouns (EN, zh, case-insensitive)', () => {
        const c = makeCharWithRelatives([
            makeRelative({ name: 'Boy', sheHe: 'he' }),
            makeRelative({ name: 'Girl', sheHe: 'she' }),
            makeRelative({ name: 'Xiao', sheHe: '他' }),
            makeRelative({ name: 'Mei', sheHe: '她' }),
            makeRelative({ name: 'Loud', sheHe: 'SHE' })
        ]);
        const text = c.getRelativesDescription(365 * 10);
        expect(text).toContain('son Boy');
        expect(text).toContain('daughter Girl');
        expect(text).toContain('son Xiao');
        expect(text).toContain('daughter Mei');
        expect(text).toContain('daughter Loud');
    });

    it('never emits NaN ages; renders the correct age when the day is valid', () => {
        const c = makeCharWithRelatives([makeRelative({ name: 'Kid', birthTotalDays: 365 * 20 })]);
        expect(c.getRelativesDescription(undefined as unknown as number)).not.toContain('NaN');
        expect(c.getRelativesDescription(NaN)).not.toContain('NaN');
        expect(c.getRelativesDescription(365 * 45)).toContain('age 24');
    });

    it('orders children oldest-first with unknown-birth entries last', () => {
        const c = makeCharWithRelatives([
            makeRelative({ name: 'Mid', birthTotalDays: 365 * 20 }),
            makeRelative({ name: 'Unknown' }),
            makeRelative({ name: 'Elder', birthTotalDays: 365 * 5 })
        ]);
        const text = c.getRelativesDescription(365 * 30);
        const iElder = text.indexOf('Elder');
        const iMid = text.indexOf('Mid');
        const iUnknown = text.indexOf('Unknown');
        expect(iElder).toBeGreaterThan(-1);
        expect(iElder).toBeLessThan(iMid);
        expect(iMid).toBeLessThan(iUnknown);
    });

    it('labels siblings older/younger with gendered nouns', () => {
        const c = makeCharWithRelatives([
            makeRelative({ name: 'Sis', relationship: 'Sibling', sheHe: 'she', birthTotalDays: 365 * 28 }),
            makeRelative({ name: 'Bro', relationship: 'Sibling', sheHe: 'he', birthTotalDays: 365 * 35 })
        ]);
        c.birthTotalDays = 365 * 30;
        const text = c.getRelativesDescription(365 * 30);
        expect(text).toContain('older sister Sis');
        expect(text).toContain('younger brother Bro');
    });
});
