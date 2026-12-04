import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@prisma-datasource';
import { coded } from '../../shared/errors';
import { SupplierService } from '../supplier/supplier.service';
import { ServiceInput } from './dto';
import { Service, ServiceSelect } from './model';

/** Hard cap so a profile stays scannable. */
const MAX_SERVICES_PER_SUPPLIER = 30;

/** Well under the column's numeric(12,2) limit (~10 billion), which used to overflow as a raw DB error. */
export const MAX_PRICE = 999_999_999;

const CURRENCIES = ['CRC', 'USD'] as const;

/**
 * Number from a price the way people type it. With both separators the
 * last one is the decimal mark. With one kind only: repeated, or followed
 * by exactly 3 digits, it groups thousands ("15.000"); otherwise it is the
 * decimal mark ("15,5"). Null when there is no number.
 */
export function parsePrice(raw: string): number | null {
  const s = raw.replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let normalized: string;
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    normalized = s.split(thousands).join('').replace(decimal, '.');
  } else {
    const sep = lastDot >= 0 ? '.' : lastComma >= 0 ? ',' : null;
    if (!sep) {
      normalized = s;
    } else {
      const parts = s.split(sep);
      const grouping = parts.length > 2 || parts[parts.length - 1].length === 3;
      normalized = grouping ? parts.join('') : parts.join('.');
    }
  }
  const n = Number(normalized);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

@Injectable()
export class ServiceService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly supplierService: SupplierService,
  ) {}

  /**
   * Free-text price → Decimal | null. Understands Costa Rican and English
   * formats: "15.000" / "15,000" (thousands), "15000,50" / "15000.50"
   * (decimals), "₡15 000". Blank = no price. Errors carry codes the
   * frontend translates (shared/lib/api-errors.ts).
   */
  private toPrice(value?: string | null): Prisma.Decimal | null {
    if (value == null || value.trim() === '') return null;
    const n = parsePrice(value);
    if (n == null) throw coded(BadRequestException, 'PRICE_INVALID', 'Price must be a number');
    if (n > MAX_PRICE) throw coded(BadRequestException, 'PRICE_TOO_HIGH', `Price can be at most ${MAX_PRICE}`);
    return new Prisma.Decimal(n.toFixed(2));
  }

  private toCurrency(value?: string | null): string {
    const code = (value || 'CRC').trim().toUpperCase();
    if (!(CURRENCIES as readonly string[]).includes(code)) {
      throw coded(BadRequestException, 'CURRENCY_INVALID', 'Currency must be CRC or USD');
    }
    return code;
  }

  /** Create or update one of the signed-in supplier's services. */
  public async save(userId: number, input: ServiceInput, { select }: ServiceSelect): Promise<Service> {
    const supplierId = await this.supplierService.supplierIdForUser(userId);
    const data = {
      name: input.name.trim(),
      description: input.description?.trim() || null,
      priceFrom: this.toPrice(input.priceFrom),
      priceUnit: input.priceUnit?.trim() || null,
      currency: this.toCurrency(input.currency),
    };

    let saved: unknown;
    if (input.serviceId) {
      await this.assertOwned(input.serviceId, supplierId);
      saved = await this.prismaService.service.update({ where: { serviceId: input.serviceId }, data, select });
    } else {
      const count = await this.prismaService.service.count({ where: { supplierId } });
      if (count >= MAX_SERVICES_PER_SUPPLIER) {
        throw new BadRequestException(`A profile can list up to ${MAX_SERVICES_PER_SUPPLIER} services`);
      }
      saved = await this.prismaService.service.create({ data: { ...data, supplierId }, select });
    }

    this.supplierService.scheduleEmbed(supplierId);
    return saved as Service;
  }

  public async remove(userId: number, serviceId: number): Promise<boolean> {
    const supplierId = await this.supplierService.supplierIdForUser(userId);
    await this.assertOwned(serviceId, supplierId);
    await this.prismaService.service.delete({ where: { serviceId } });
    this.supplierService.scheduleEmbed(supplierId);
    return true;
  }

  private async assertOwned(serviceId: number, supplierId: number): Promise<void> {
    const existing = await this.prismaService.service.findUnique({
      where: { serviceId },
      select: { supplierId: true },
    });
    if (!existing || existing.supplierId !== supplierId) throw new NotFoundException('Service not found');
  }
}
