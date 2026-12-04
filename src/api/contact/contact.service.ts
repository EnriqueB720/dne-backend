import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import { PrismaService } from '@prisma-datasource';
import { EmailService } from '../../shared/email/email.service';
import { shortName } from '../review/review.service';
import { ContactLogInput } from './dto';
import { ReviewPrompt, SavedContact } from './model';

/** Repeat clicks on the same supplier inside this window are one contact. */
const CONTACT_DEDUPE_MS = 24 * 60 * 60 * 1000;

/**
 * How long after contacting a supplier we ask "How did it go?". Long enough
 * for the job to have happened; tune per environment (set it to 0 locally to
 * see prompts straight away).
 */
export function reviewPromptDelayMs(): number {
  const hours = Number(process.env.REVIEW_PROMPT_DELAY_HOURS ?? 48);
  return (Number.isFinite(hours) && hours >= 0 ? hours : 48) * 60 * 60 * 1000;
}

/** Contacts older than this are never prompted — the moment has passed. */
export const REVIEW_PROMPT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly emailService: EmailService,
  ) {}

  /** Customer profile for a signed-in user, or null (guest / supplier-only). */
  private async customerIdFor(userId: number | null): Promise<number | null> {
    if (userId == null) return null;
    const customer = await this.prismaService.customer.findUnique({
      where: { userId },
      select: { customerId: true },
    });
    return customer?.customerId ?? null;
  }

  /**
   * Customer anchor for a signed-in user, created on first use. Supplier
   * accounts have none from signup; this lets them keep contacts too
   * without changing their account type (is_customer stays as it was).
   */
  private async ensureCustomerId(userId: number | null): Promise<number | null> {
    if (userId == null) return null;
    const customer = await this.prismaService.customer.upsert({
      where: { userId },
      create: { userId },
      update: {},
      select: { customerId: true },
    });
    return customer.customerId;
  }

  /**
   * Record that someone reached out to a supplier. Best-effort from the
   * client's point of view — it never blocks the call or the email opening.
   */
  public async log(data: ContactLogInput, userId: number | null): Promise<boolean> {
    const supplier = await this.prismaService.supplier.findFirst({
      where: { supplierId: data.supplierId, deletedAt: null },
      select: { userId: true },
    });
    if (!supplier) {
      throw new NotFoundException(`Supplier ${data.supplierId} not found`);
    }
    // A supplier opening their own contact links isn't a lead.
    if (userId != null && supplier.userId === userId) return false;

    // Any signed-in user (a supplier too) keeps their contacts, so they show
    // up in "Mis contactos".
    const customerId = await this.ensureCustomerId(userId);
    const deviceId = customerId == null ? data.deviceId?.slice(0, 100) : undefined;

    if (customerId != null || deviceId) {
      const recent = await this.prismaService.contactEvent.findFirst({
        where: {
          supplierId: data.supplierId,
          ...(customerId != null ? { customerId } : { deviceId }),
          createdAt: { gte: new Date(Date.now() - CONTACT_DEDUPE_MS) },
        },
        select: { contactEventId: true },
      });
      if (recent) return true;
    }

    await this.prismaService.contactEvent.create({
      data: {
        supplierId: data.supplierId,
        customerId,
        deviceId,
        channel: data.channel,
        source: data.source?.slice(0, 20),
      },
    });

    // Email the business about the new lead. Only for contacts we can
    // de-duplicate (signed-in customer or device), so repeated anonymous
    // clicks can't flood a supplier's inbox. Never blocks the caller.
    if (customerId != null || deviceId) {
      void this.notifySupplier(data.supplierId, userId, data.channel).catch((err) =>
        this.logger.warn(`New-contact notice for supplier ${data.supplierId} failed: ${(err as Error).message}`),
      );
    }
    return true;
  }

  private async notifySupplier(supplierId: number, customerUserId: number | null, channel: string): Promise<void> {
    if (!this.emailService.isEnabled()) return;
    const supplier = await this.prismaService.supplier.findUnique({
      where: { supplierId },
      select: { companyName: true, businessEmail: true, user: { select: { email: true, language: true } } },
    });
    const to = supplier?.businessEmail || supplier?.user?.email;
    if (!supplier || !to) return;
    const customer = customerUserId != null
      ? await this.prismaService.user.findUnique({ where: { userId: customerUserId }, select: { name: true } })
      : null;
    const base = (process.env.FRONTEND_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
    await this.emailService.sendNewContactNotice(to, {
      businessName: supplier.companyName,
      customerName: customer ? shortName(customer.name) : null,
      channel,
      dashboardUrl: `${base}/provider`,
      language: supplier.user?.language === 'ENGLISH' ? 'en' : 'es',
    });
  }

  /**
   * Everyone the signed-in customer has reached out to, newest first — the
   * "saved interactions" list. Guests have none (sign in to keep them).
   */
  public async savedContacts(userId: number): Promise<SavedContact[]> {
    const customerId = await this.customerIdFor(userId);
    if (customerId == null) return [];

    const events = await this.prismaService.contactEvent.findMany({
      where: { customerId, supplier: { deletedAt: null } },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        supplierId: true,
        channel: true,
        createdAt: true,
        supplier: {
          select: {
            companyName: true,
            city: true,
            province: true,
            businessPhone: true,
            whatsappNumber: true,
            businessEmail: true,
            websiteUrl: true,
            reviewsReceived: { where: { customerId }, select: { rating: true }, take: 1 },
          },
        },
      },
    });

    const bySupplier = new Map<number, SavedContact>();
    for (const e of events) {
      const existing = bySupplier.get(e.supplierId);
      if (existing) {
        existing.contactCount += 1;
        continue;
      }
      bySupplier.set(e.supplierId, {
        supplierId: e.supplierId,
        companyName: e.supplier.companyName,
        city: e.supplier.city ?? undefined,
        province: e.supplier.province ?? undefined,
        businessPhone: e.supplier.businessPhone ?? undefined,
        whatsappNumber: e.supplier.whatsappNumber ?? undefined,
        businessEmail: e.supplier.businessEmail ?? undefined,
        websiteUrl: e.supplier.websiteUrl ?? undefined,
        lastContactedAt: e.createdAt,
        lastChannel: e.channel,
        contactCount: 1,
        myRating: e.supplier.reviewsReceived[0]?.rating,
      });
    }
    return [...bySupplier.values()];
  }

  /**
   * Called right after sign-in: contacts made as a guest on this device
   * become the customer's, so they show up in their saved list.
   */
  public async mergeGuestContacts(userId: number, deviceId: string): Promise<number> {
    const customerId = await this.customerIdFor(userId);
    if (customerId == null || !deviceId) return 0;
    const { count } = await this.prismaService.contactEvent.updateMany({
      where: { deviceId: deviceId.slice(0, 100), customerId: null },
      data: { customerId, deviceId: null },
    });
    return count;
  }

  /**
   * Suppliers the customer contacted a while ago, hasn't reviewed and hasn't
   * waved off — newest contact first.
   */
  public async pendingPrompts(userId: number): Promise<ReviewPrompt[]> {
    const customerId = await this.customerIdFor(userId);
    if (customerId == null) return [];

    const now = Date.now();
    const events = await this.prismaService.contactEvent.findMany({
      where: {
        customerId,
        reviewPromptDismissedAt: null,
        createdAt: {
          lte: new Date(now - reviewPromptDelayMs()),
          gte: new Date(now - REVIEW_PROMPT_MAX_AGE_MS),
        },
        supplier: {
          deletedAt: null,
          reviewsReceived: { none: { customerId } },
        },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        supplierId: true,
        createdAt: true,
        supplier: { select: { companyName: true, city: true } },
      },
      take: 100,
    });

    // Newest-first, so the first row per supplier is its latest contact.
    const bySupplier = new Map<number, ReviewPrompt>();
    for (const e of events) {
      if (bySupplier.has(e.supplierId)) continue;
      bySupplier.set(e.supplierId, {
        supplierId: e.supplierId,
        companyName: e.supplier.companyName,
        city: e.supplier.city ?? undefined,
        contactedAt: e.createdAt,
      });
    }
    return [...bySupplier.values()].slice(0, 10);
  }

  /** "Not now" — stop asking about this supplier until they're contacted again. */
  public async dismissPrompt(userId: number, supplierId: number): Promise<boolean> {
    const customerId = await this.customerIdFor(userId);
    if (customerId == null) return false;
    await this.prismaService.contactEvent.updateMany({
      where: { customerId, supplierId, reviewPromptDismissedAt: null },
      data: { reviewPromptDismissedAt: new Date() },
    });
    return true;
  }
}
