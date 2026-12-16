import { prisma } from "../lib/prisma";

export class UserRepository {
  async findByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  }

  async findById(id: number) {
    return prisma.user.findUnique({ where: { id } });
  }

  async findByGoogleId(googleId: string) {
    return prisma.user.findUnique({ where: { googleId } });
  }

  async create(data: {
    name: string;
    email: string;
    passwordHash?: string;
    phone?: string;
    phoneEmergency?: string;
    emergencyEmail?: string;
    googleId?: string;
    authProvider?: string;
  }) {
    return prisma.user.create({ data });
  }

  async updateById(id: number, data: Partial<{
    name: string;
    phone: string;
    phoneEmergency: string;
    emergencyEmail: string;
    pinHash: string;
    emailVerified: boolean;
    googleId: string;
    authProvider: string;
  }>) {
    return prisma.user.update({ where: { id }, data });
  }
}
