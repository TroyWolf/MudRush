import { RULES, type Team } from './constants';
import { teamSideAt } from './map';

/**
 * Home-turf tagging: a runner can tag an enemy who is on the tagger's half,
 * or who carries the tagger's flag anywhere on the field.
 */
export function canTagAt(taggerTeam: Team, target: { x: number; carry: -1 | Team }): boolean {
  return target.carry === taggerTeam || teamSideAt(target.x) === taggerTeam;
}

/** Is a target position inside the tagger's reach (horizontal reach, in front, similar height)? */
export function inTagReach(tagger: { x: number; y: number; z: number; yaw: number }, target: { x: number; y: number; z: number }): boolean {
  const dx = target.x - tagger.x, dz = target.z - tagger.z, d = Math.hypot(dx, dz);
  if (Math.abs(target.y - tagger.y) > 1.6) return false;
  if (d <= RULES.tagReachClose) return true;
  if (d > RULES.tagReach) return false;
  const fx = -Math.sin(tagger.yaw), fz = -Math.cos(tagger.yaw);
  return (dx * fx + dz * fz) / d >= RULES.tagCone;
}

export type FlagState = 'home' | 'carried' | 'dropped';
