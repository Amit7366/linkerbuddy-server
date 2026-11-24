import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

export type TeamMemberView = {
  userId: string;
  name: string | null;
  email: string;
  role: string;
};

export type TeamView = {
  id: string;
  name: string;
  members: TeamMemberView[];
};

const teamInclude = {
  members: {
    orderBy: { createdAt: "asc" as const },
    include: {
      user: { select: { id: true, name: true, email: true, role: true } },
    },
  },
} satisfies Prisma.TeamInclude;

function present(team: Prisma.TeamGetPayload<{ include: typeof teamInclude }>): TeamView {
  return {
    id: team.id,
    name: team.name,
    members: team.members.map((member) => ({
      userId: member.user.id,
      name: member.user.name,
      email: member.user.email,
      role: member.user.role,
    })),
  };
}

async function loadTeam(id: string) {
  const team = await prisma.team.findUnique({ where: { id }, include: teamInclude });
  if (!team) throw new AppError("Team not found", 404, "NOT_FOUND");
  return present(team);
}

export async function listTeams(): Promise<TeamView[]> {
  const teams = await prisma.team.findMany({
    orderBy: [{ name: "asc" }, { createdAt: "asc" }],
    include: teamInclude,
  });
  return teams.map(present);
}

export async function createTeam(name: string): Promise<TeamView> {
  const team = await prisma.team.create({
    data: { name },
    include: teamInclude,
  });
  return present(team);
}

export async function addTeamMember(teamId: string, userId: string): Promise<TeamView> {
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
  if (!team) throw new AppError("Team not found", 404, "NOT_FOUND");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw new AppError("User not found", 404, "NOT_FOUND");
  const already = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
    select: { id: true },
  });
  if (already) throw new AppError("This person is already on the team", 409, "CONFLICT");
  try {
    await prisma.teamMember.create({ data: { teamId, userId } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError("This person is already on the team", 409, "CONFLICT");
    }
    throw error;
  }
  return loadTeam(teamId);
}

export async function removeTeamMember(teamId: string, userId: string): Promise<TeamView> {
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
  if (!team) throw new AppError("Team not found", 404, "NOT_FOUND");
  const removed = await prisma.teamMember.deleteMany({ where: { teamId, userId } });
  if (removed.count === 0) throw new AppError("Team member not found", 404, "NOT_FOUND");
  return loadTeam(teamId);
}
