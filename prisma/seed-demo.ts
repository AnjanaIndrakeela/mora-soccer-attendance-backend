/** Adds a repeatable, non-destructive demo roster and match data. */
import { prisma } from "../src/lib/prisma.js";
import { hashPassword } from "../src/services/auth.service.js";

const names = [
  ["Demo Kasun Perera", "Goalkeeper", "GK", ["GK"]],
  ["Demo Nuwan Fernando", "Defender", "CB", ["CB", "RB"]],
  ["Demo Tharindu Silva", "Defender", "CB", ["CB", "LB"]],
  ["Demo Dilshan Jayasuriya", "Defender", "RB", ["RB", "RWB"]],
  ["Demo Chamika Bandara", "Defender", "LB", ["LB", "LWB"]],
  ["Demo Isuru Wijesinghe", "Midfielder", "CDM", ["CDM", "CM"]],
  ["Demo Sahan Dissanayake", "Midfielder", "CM", ["CM", "CAM"]],
  ["Demo Ravindu Herath", "Midfielder", "CM", ["CM", "CDM"]],
  ["Demo Pasindu Gunawardena", "Midfielder", "RW", ["RW", "RM"]],
  ["Demo Akila Rathnayake", "Midfielder", "LW", ["LW", "LM"]],
  ["Demo Hasitha Karunaratne", "Forward", "ST", ["ST", "CF"]],
  ["Demo Janith Mendis", "Forward", "CF", ["CF", "ST"]],
  ["Demo Lahiru Samarakoon", "Forward", "CAM", ["CAM", "LW"]],
  ["Demo Minura Weerasinghe", "Forward", "ST", ["ST", "RW"]],
  ["Demo Sachin Abeysekara", "Goalkeeper", "GK", ["GK"]],
  ["Demo Yasiru Ekanayake", "Defender", "CB", ["CB", "CDM"]],
  ["Demo Kavindu Senanayake", "Midfielder", "CM", ["CM", "RW"]],
  ["Demo Oshada Liyanage", "Forward", "ST", ["ST", "CF"]],
  ["Demo Dinuka Premaratne", "Defender", "RB", ["RB", "CB"]],
  ["Demo Supun Kodithuwakku", "Midfielder", "CDM", ["CDM", "CM"]],
] as const;

async function main() {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? "admin@morasoccer.lk").toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? "admin12345";
  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    create: { email: adminEmail, passwordHash: await hashPassword(adminPassword), role: "ADMIN" },
    update: { passwordHash: await hashPassword(adminPassword) },
  });

  const players = [];
  for (const [i, [name, position, primary, positions]] of names.entries()) {
    const player = await prisma.player.upsert({
      where: { indexNo: `DEMO${String(i + 1).padStart(4, "0")}` },
      create: {
        name, position, indexNo: `DEMO${String(i + 1).padStart(4, "0")}`,
        jerseyNumber: i + 1, batch: "DEMO", faculty: "Demo Faculty", department: "Football",
        heightCm: 165 + (i * 7) % 24, weightKg: 58 + (i * 3) % 24,
        positions: { create: positions.map((p) => ({ position: p, isPrimary: p === primary })) },
      },
      update: {},
    });
    players.push(player);
  }

  const now = new Date();
  const pastDate = new Date(now.getTime() - 14 * 86400000);
  const olderDate = new Date(now.getTime() - 35 * 86400000);
  const upcomingDate = new Date(now.getTime() + 7 * 86400000);
  const past = await prisma.match.upsert({
    where: { id: "demo-match-performance" },
    create: { id: "demo-match-performance", opponent: "Demo University (Past)", date: pastDate, result: "WIN", scoreFor: 3, scoreAgainst: 1, formation: "4-3-3" },
    update: {},
  });
  const older = await prisma.match.upsert({
    where: { id: "demo-match-set-pieces" },
    create: { id: "demo-match-set-pieces", opponent: "Demo College (Past)", date: olderDate, result: "DRAW", scoreFor: 2, scoreAgainst: 2, formation: "4-2-3-1" },
    update: {},
  });
  const upcoming = await prisma.match.upsert({
    where: { id: "demo-match-upcoming" },
    create: { id: "demo-match-upcoming", opponent: "Demo Institute (Upcoming)", date: upcomingDate, formation: "4-3-3" },
    update: {},
  });

  for (const [i, player] of players.entries()) {
    await prisma.matchAppearance.upsert({
      where: { matchId_playerId: { matchId: past.id, playerId: player.id } },
      create: { matchId: past.id, playerId: player.id, started: i < 11, substitute: i >= 11, minutes: i < 11 ? 90 : 25, goals: [10, 11, 12].includes(i) ? 1 : 0, shots: i > 8 ? 3 : 1, shotsOnTarget: i > 8 ? 2 : 1, coachRating: 6 + (i % 5), yellowCards: i === 5 ? 1 : 0 },
      update: {},
    });
    await prisma.matchAppearance.upsert({
      where: { matchId_playerId: { matchId: older.id, playerId: player.id } },
      create: { matchId: older.id, playerId: player.id, started: i < 11, substitute: i >= 11, minutes: i < 11 ? 85 : 30, goals: i === 10 ? 1 : 0, shots: i > 8 ? 2 : 1, shotsOnTarget: i > 8 ? 1 : 0, coachRating: 6 + ((i + 2) % 5) },
      update: {},
    });
  }

  for (const [i, player] of players.entries()) {
    await prisma.playerAvailability.upsert({
      where: { matchId_playerId: { matchId: upcoming.id, playerId: player.id } },
      create: { matchId: upcoming.id, playerId: player.id, status: i === 13 ? "INJURED" : i === 8 ? "DOUBTFUL" : "AVAILABLE", reason: i === 13 ? "Demo injury" : i === 8 ? "Demo fitness check" : null },
      update: {},
    });
  }

  await prisma.setPieceEvent.upsert({
    where: { id: "demo-set-piece-goal" },
    create: { id: "demo-set-piece-goal", matchId: past.id, teamContext: "OUR_TEAM", type: "FREE_KICK", ourPlayerId: players[10]!.id, xCoordinate: 0.62, yCoordinate: 0.35, shotZone: "right", outcome: "GOAL" },
    update: {},
  });
  await prisma.setPieceEvent.upsert({
    where: { id: "demo-set-piece-saved" },
    create: { id: "demo-set-piece-saved", matchId: older.id, teamContext: "OUR_TEAM", type: "PENALTY", ourPlayerId: players[10]!.id, outcome: "SAVED" },
    update: {},
  });

  console.log(`Demo data is ready: ${players.length} players, two performance matches, availability and set-piece examples, and one upcoming fixture.`);
  console.log(`Admin login: ${admin.email} / ${adminPassword}`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
