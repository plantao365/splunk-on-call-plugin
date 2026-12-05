import { describe, expect, it } from 'vitest';
import { buildPeoplePlan, type PlanShift, type WeekdayHour } from './rotation-plan.js';
import { buildMemberOverrides, type UnifiedMember } from './unified.js';
import { adoptable, reconcile, type Desired } from './sync.js';

const sp = (iso: string) => new Date(`${iso}:00-03:00`);
// Quinta 2026-12-03 12:00: plantão regular 18h às 8h em dias úteis, 8h às 8h em fim de semana.
const NOW = sp('2026-12-03T12:00');
const HOURS = (): Map<number, WeekdayHour> =>
  new Map([0, 1, 2, 3, 4, 5, 6].map((d) => [d, d === 0 || d === 6 ? { start: 8, end: 8 } : { start: 18, end: 8 }]));

const ana: UnifiedMember = { userId: 'u1', name: 'Ana', username: 'ana' };
const bia: UnifiedMember = { userId: 'u2', name: 'Bia', username: 'bia' };
const cris: UnifiedMember = { userId: 'u3', name: 'Cris', username: 'cris' };

describe('buildPeoplePlan com membros', () => {
  it('um turno de horário comercial por membro nos intervalos fora do plantão', () => {
    const plan = buildPeoplePlan({ hours: HOURS(), shifts: [], baseUsername: 'base', now: NOW, horizonDays: 14, members: ['ana', 'bia'] });
    const comercial = plan.shifts.filter((s) => s.label.startsWith('Comercial'));
    expect(comercial.map((s) => s.usernames)).toEqual([['ana'], ['bia']]);
    expect(comercial[0]!.label).toBe('Comercial 08:00-18:00 (ana)');
    expect(comercial[0]!.days).toEqual(['m', 't', 'w', 'th', 'f']);
  });

  it('usuário base que também é membro não ganha cobertura base (aparece uma vez só)', () => {
    const plan = buildPeoplePlan({ hours: HOURS(), shifts: [], baseUsername: 'ana', now: NOW, horizonDays: 14, members: ['ana', 'bia'] });
    expect(plan.shifts.some((s) => s.label.startsWith('Cobertura base'))).toBe(false);
    const ana = plan.shifts.filter((s) => s.usernames.includes('ana') && s.label.startsWith('Comercial'));
    expect(ana).toHaveLength(1);
  });

  it('usuário base fora dos membros mantém a cobertura base', () => {
    const plan = buildPeoplePlan({ hours: HOURS(), shifts: [], baseUsername: 'base', now: NOW, horizonDays: 14, members: ['ana'] });
    expect(plan.shifts.some((s) => s.label.startsWith('Cobertura base'))).toBe(true);
  });

  it('sem membros não cria turno de horário comercial', () => {
    const plan = buildPeoplePlan({ hours: HOURS(), shifts: [], baseUsername: 'base', now: NOW, horizonDays: 14 });
    expect(plan.shifts.some((s) => s.label.startsWith('Comercial'))).toBe(false);
  });
});

describe('buildMemberOverrides', () => {
  const base = { hours: HOURS(), now: NOW, horizonDays: 7 };

  it('sem exceção nem ausência: nada', () => {
    expect(buildMemberOverrides({ ...base, members: [ana, bia], deviations: [], absences: [] })).toEqual([]);
  });

  it('feriado (plantão o dia todo): cada membro vira o plantonista no horário comercial', () => {
    const holiday: PlanShift = { startsAt: sp('2026-12-08T08:00'), endsAt: sp('2026-12-09T08:00'), username: 'dino' };
    const out = buildMemberOverrides({ ...base, members: [ana, bia], deviations: [holiday], absences: [] });
    expect(out).toHaveLength(2);
    expect(out.map((o) => o.member.username)).toEqual(['ana', 'bia']);
    expect(out.every((o) => o.replacement === 'dino')).toBe(true);
    expect(out[0]!.start).toEqual(sp('2026-12-08T08:00'));
    expect(out[0]!.end).toEqual(sp('2026-12-08T18:00'));
  });

  it('usuário base que também é membro não ganha override de membro (o do plantão sobre a base já o cobre)', () => {
    const holiday: PlanShift = { startsAt: sp('2026-12-08T08:00'), endsAt: sp('2026-12-09T08:00'), username: 'dino' };
    const out = buildMemberOverrides({ ...base, members: [ana, bia], deviations: [holiday], absences: [], baseUsername: 'ana' });
    expect(out.map((o) => o.member.username)).toEqual(['bia']);
  });

  it('plantonista que também é membro não substitui a si mesmo', () => {
    const holiday: PlanShift = { startsAt: sp('2026-12-08T08:00'), endsAt: sp('2026-12-09T08:00'), username: 'ana' };
    const out = buildMemberOverrides({ ...base, members: [ana, bia], deviations: [holiday], absences: [] });
    expect(out.map((o) => o.member.username)).toEqual(['bia']);
  });

  it('exceção que começa mais cedo (24/12 às 12h): do início da exceção até o fim do horário comercial', () => {
    const eve: PlanShift = { startsAt: sp('2026-12-04T12:00'), endsAt: sp('2026-12-05T08:00'), username: 'dino' };
    const out = buildMemberOverrides({ ...base, members: [ana], deviations: [eve], absences: [] });
    expect(out).toHaveLength(1);
    expect(out[0]!.start).toEqual(sp('2026-12-04T12:00'));
    expect(out[0]!.end).toEqual(sp('2026-12-04T18:00'));
  });

  it('férias: o membro é substituído por outro disponível, só nos dias de ausência', () => {
    const out = buildMemberOverrides({
      ...base,
      members: [ana, bia],
      deviations: [],
      absences: [{ userId: 'u1', startDate: '2026-12-07', endDate: '2026-12-08' }],
    });
    expect(out.map((o) => [o.member.username, o.replacement])).toEqual([
      ['ana', 'bia'],
      ['ana', 'bia'],
    ]);
    expect(out[0]!.start).toEqual(sp('2026-12-07T08:00'));
    expect(out[1]!.start).toEqual(sp('2026-12-08T08:00'));
  });

  it('todos ausentes: sem substituto, sem override', () => {
    const out = buildMemberOverrides({
      ...base,
      members: [ana, bia],
      deviations: [],
      absences: [
        { userId: 'u1', startDate: '2026-12-07', endDate: '2026-12-07' },
        { userId: 'u2', startDate: '2026-12-07', endDate: '2026-12-07' },
      ],
    });
    expect(out).toEqual([]);
  });

  it('ausência em dia de exceção: a exceção prevalece e a ausência cobre só o resto', () => {
    const eve: PlanShift = { startsAt: sp('2026-12-07T12:00'), endsAt: sp('2026-12-08T08:00'), username: 'dino' };
    const out = buildMemberOverrides({
      ...base,
      members: [ana, bia, cris],
      deviations: [eve],
      absences: [{ userId: 'u1', startDate: '2026-12-07', endDate: '2026-12-07' }],
    });
    const anaOut = out.filter((o) => o.member.username === 'ana').sort((a, b) => a.start.getTime() - b.start.getTime());
    expect(anaOut.map((o) => [o.replacement, o.start, o.end])).toEqual([
      ['bia', sp('2026-12-07T08:00'), sp('2026-12-07T12:00')],
      ['dino', sp('2026-12-07T12:00'), sp('2026-12-07T18:00')],
    ]);
  });

  it('descarta o que já passou', () => {
    const past: PlanShift = { startsAt: sp('2026-12-01T08:00'), endsAt: sp('2026-12-02T08:00'), username: 'dino' };
    expect(buildMemberOverrides({ ...base, members: [ana], deviations: [past], absences: [] })).toEqual([]);
  });
});

describe('reconcile com usuário original por override', () => {
  const shift = (start: string, end: string) => ({ startsAt: sp(start), endsAt: sp(end), userId: 'u', userName: 'U', email: '' });

  it('mesma janela e mesmo plantonista, membros diferentes: dois overrides, nenhum colapsa', () => {
    const s = shift('2026-12-08T08:00', '2026-12-08T18:00');
    const desired: Desired[] = [
      { shift: s, username: 'dino', baseUsername: 'ana' },
      { shift: s, username: 'dino', baseUsername: 'bia' },
    ];
    expect(reconcile(desired, [], NOW).create).toHaveLength(2);
  });

  it('mantém o que já existe com o mesmo usuário original e remove o de outro original', () => {
    const s = shift('2026-12-08T08:00', '2026-12-08T18:00');
    const managed = [
      { publicId: 'a', startsAt: s.startsAt, endsAt: s.endsAt, assignedUsername: 'dino', baseUsername: 'ana' },
      { publicId: 'b', startsAt: s.startsAt, endsAt: s.endsAt, assignedUsername: 'dino', baseUsername: 'cris' },
    ];
    const plan = reconcile([{ shift: s, username: 'dino', baseUsername: 'ana' }], managed, NOW);
    expect(plan.keep.map((k) => k.managed.publicId)).toEqual(['a']);
    expect(plan.remove.map((m) => m.publicId)).toEqual(['b']);
  });

  it('adota override remoto de um membro com a mesma janela e atribuição', () => {
    const s = shift('2026-12-08T08:00', '2026-12-08T18:00');
    const remote = [
      {
        publicId: 'x',
        username: 'ana',
        start: s.startsAt.toISOString(),
        end: s.endsAt.toISOString(),
        assignments: [{ policySlug: 'pol', username: 'dino' }],
      },
    ];
    const adopted = adoptable(remote as never, [], [{ shift: s, username: 'dino', baseUsername: 'ana' }], 'base', 'pol');
    expect(adopted).toEqual([expect.objectContaining({ publicId: 'x', baseUsername: 'ana' })]);
  });
});
