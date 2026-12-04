import { Field, InputType } from '@nestjs/graphql';
import { IsOptional, MaxLength } from 'class-validator';

/**
 * Unsaved profile text from the "Mi negocio" form. When given, the skill
 * draft uses it instead of the saved values, so "Suggest with AI" works on
 * what the supplier just typed. Services and categories still come from
 * the saved profile.
 */
@InputType()
export class SkillDraftInput {
  @IsOptional()
  @MaxLength(120)
  @Field({ nullable: true })
  companyName?: string;

  @IsOptional()
  @MaxLength(160)
  @Field({ nullable: true })
  tagline?: string;

  @IsOptional()
  @MaxLength(4000)
  @Field({ nullable: true })
  description?: string;
}
