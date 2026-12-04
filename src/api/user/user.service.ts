import { ConflictException, Injectable } from '@nestjs/common';

import { PrismaService } from '@prisma-datasource';
import { coded, phoneDigits } from '../../shared/errors';
import { UserUpdateInput } from './dto';
import { User, UserSelect } from './model';

@Injectable()
export class UserService {
  constructor(private readonly prismaService: PrismaService) {}

  public async findById(userId: number, { select }: UserSelect): Promise<User> {
    return (await this.prismaService.user.findFirst({
      where: { userId, deletedAt: null },
      select,
    })) as unknown as User;
  }

  public async findUserPassword(email: string): Promise<string | null> {
    const user = await this.prismaService.user.findUnique({
      where: { email },
      select: { password: true },
    });
    return user?.password ?? null;
  }

  public async update(
    userId: number,
    data: UserUpdateInput,
    { select }: UserSelect,
  ): Promise<User> {
    if (data.phone) {
      // Digits only, same rule as signup (AuthService.assertPhoneAvailable).
      const digits = phoneDigits(data.phone);
      const taken = await this.prismaService.$queryRaw<{ user_id: number }[]>`
        SELECT user_id FROM "user"
        WHERE deleted_at IS NULL AND user_id <> ${userId}
          AND regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = ${digits}
        LIMIT 1`;
      if (taken.length > 0) throw coded(ConflictException, 'PHONE_TAKEN', 'Phone number already in use');
    }
    return (await this.prismaService.user.update({
      where: { userId },
      data: {
        name: data.name?.trim() || undefined,
        phone: data.phone === '' ? null : data.phone,
        language: data.language,
        profilePicture: data.profilePicture === '' ? null : data.profilePicture,
      },
      select,
    })) as unknown as User;
  }
}
