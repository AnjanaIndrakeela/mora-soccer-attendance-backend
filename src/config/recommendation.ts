/** Starting rule weights. Calibrate these with club history; each role's weights should total 1. */
export const RECOMMENDATION_WEIGHTS = {
  goalkeeper: { coach: 0.9, goals: 0, shotsOnTarget: 0, shots: 0, recentForm: 0, discipline: 0.1, attendance: 0 },
  centreBack: { coach: 0.85, goals: 0.05, shotsOnTarget: 0.05, shots: 0, recentForm: 0, discipline: 0.05, attendance: 0 },
  overlappingFullback: { coach: 0.35, goals: 0.25, shotsOnTarget: 0.1, shots: 0.05, recentForm: 0.15, discipline: 0.05, attendance: 0.05 },
  centralMidfielder: { coach: 0.72, goals: 0.07, shotsOnTarget: 0.04, shots: 0.03, recentForm: 0.09, discipline: 0.03, attendance: 0.02 },
  attackingMidfielder: { coach: 0.45, goals: 0.2, shotsOnTarget: 0.1, shots: 0.05, recentForm: 0.12, discipline: 0.05, attendance: 0.03 },
  striker: { coach: 0.35, goals: 0.35, shotsOnTarget: 0.2, shots: 0.05, recentForm: 0, discipline: 0.05, attendance: 0 },
} as const;
