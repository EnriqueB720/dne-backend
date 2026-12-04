import { Field, InputType, Int } from '@nestjs/graphql';
import { MaxLength } from 'class-validator';

@InputType()
export class ReviewResponseInput {
  @Field(() => Int)
  reviewId: number;

  /** Blank removes the reply. */
  @MaxLength(1000)
  @Field()
  text: string;
}
