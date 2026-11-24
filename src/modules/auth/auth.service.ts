import { authModel } from "@/modules/auth/auth.model.js";
import { verifyRefreshToken, type RefreshTokenPayload } from "@/lib/jwt.js";
import { AppError } from "@/utils/appError.js";
import type { AuthTokensResponse, AuthUserResponse, LoginInput, RegisterInput } from "./auth.types.js";
import { randomUUID } from "crypto";
import type { Role } from "@prisma/client";
import { getRefreshTokenExpiry, signAccessToken, signRefreshToken } from "@/lib/jwt.js";
import { comparePassword, hashPassword, hashToken } from "@/lib/password.js";

const ROLES: readonly Role[] = ["CUSTOMER", "STAFF", "ADMIN", "SUPER_ADMIN"];

function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

function issuedRole(payload: RefreshTokenPayload): Role | undefined {
  if (payload.role === undefined) return undefined;
  return isRole(payload.role) ? payload.role : undefined;
}

function toAuthUser(user: {
  id: string;
  email: string;
  name: string | null;
  role: AuthUserResponse["role"];
}): AuthUserResponse {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
}

async function issueTokens(user: {
  id: string;
  email: string;
  name: string | null;
  role: AuthUserResponse["role"];
}): Promise<{ accessToken: string; refreshToken: string }> {
  const jti = randomUUID();
  const accessToken = signAccessToken({
    sub: user.id,
    email: user.email,
    role: user.role,
  });
  const refreshToken = signRefreshToken({ sub: user.id, jti, role: user.role });
  const tokenHash = await hashToken(refreshToken);

  await authModel.createRefreshToken({
    tokenHash,
    userId: user.id,
    expiresAt: getRefreshTokenExpiry(),
  });

  return { accessToken, refreshToken };
}

export const authService = {
  async register(input: RegisterInput): Promise<AuthTokensResponse & { refreshToken: string }> {
    const existing = await authModel.findUserByEmail(input.email);
    if (existing) {
      throw new AppError("Email already registered", 409, "EMAIL_EXISTS");
    }

    const passwordHash = await hashPassword(input.password);
    const user = await authModel.createUser({
      email: input.email,
      passwordHash,
      name: input.name,
      role: "CUSTOMER",
    });

    const tokens = await issueTokens(user);
    return {
      user: toAuthUser(user),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  },

  async login(input: LoginInput): Promise<AuthTokensResponse & { refreshToken: string }> {
    const user = await authModel.findUserByEmail(input.email);
    if (!user) {
      throw new AppError("Invalid email or password", 401, "INVALID_CREDENTIALS");
    }

    const valid = await comparePassword(input.password, user.passwordHash);
    if (!valid) {
      throw new AppError("Invalid email or password", 401, "INVALID_CREDENTIALS");
    }

    // Drop prior refresh rows (incl. legacy bcrypt) so they can't poison lookup
    await authModel.deleteRefreshTokensByUserId(user.id);
    const tokens = await issueTokens(user);
    return {
      user: toAuthUser(user),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  },

  async refresh(refreshToken: string): Promise<AuthTokensResponse & { refreshToken: string }> {
    let payload: RefreshTokenPayload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      throw new AppError("Invalid refresh token", 401, "INVALID_REFRESH_TOKEN");
    }

    const tokenHash = await hashToken(refreshToken);
    const matchedToken = await authModel.findRefreshTokenByHash(tokenHash);

    if (!matchedToken || matchedToken.expiresAt < new Date()) {
      if (matchedToken) {
        await authModel.deleteRefreshToken(matchedToken.id).catch(() => null);
      }
      throw new AppError("Invalid or expired refresh token", 401, "INVALID_REFRESH_TOKEN");
    }

    const user = await authModel.findUserById(payload.sub);
    const roleAtIssue = payload.role === undefined ? undefined : issuedRole(payload);
    const roleMismatch = payload.role !== undefined && roleAtIssue !== user?.role;
    if (!user || payload.sub !== matchedToken.userId || roleMismatch) {
      await authModel.deleteRefreshToken(matchedToken.id).catch(() => null);
      throw new AppError("Invalid or expired refresh token", 401, "INVALID_REFRESH_TOKEN");
    }

    await authModel.deleteRefreshToken(matchedToken.id);
    const tokens = await issueTokens(user);

    return {
      user: toAuthUser(user),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  },

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;

    try {
      verifyRefreshToken(refreshToken);
      const tokenHash = await hashToken(refreshToken);
      const matched = await authModel.findRefreshTokenByHash(tokenHash);
      if (matched) {
        await authModel.deleteRefreshToken(matched.id);
      }
    } catch {
      // Ignore invalid tokens on logout
    }
  },
};
