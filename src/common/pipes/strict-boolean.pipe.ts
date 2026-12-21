import { ArgumentMetadata, Injectable, ValidationPipe } from '@nestjs/common';

/**
 * ValidationPipe that fixes boolean strings BEFORE implicit conversion.
 *
 * `enableImplicitConversion` turns the string `"false"` into
 * `Boolean("false") === true` (fail-open), and a `@Transform` decorator cannot
 * help because it runs after the conversion. This pipe coerces only
 * `"true"`/`"false"` for properties whose reflected `design:type` is Boolean,
 * leaving every other string field untouched.
 */
@Injectable()
export class StrictBooleanPipe extends ValidationPipe {
  override async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    const metatype = metadata.metatype;
    if (
      metadata.type === 'body' &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      metatype?.prototype !== undefined
    ) {
      const copy: Record<string, unknown> = {
        ...(value as Record<string, unknown>),
      };
      for (const [key, raw] of Object.entries(copy)) {
        if (raw !== 'true' && raw !== 'false') continue;
        if (Reflect.getMetadata('design:type', metatype.prototype, key) === Boolean) {
          copy[key] = raw === 'true';
        }
      }
      return super.transform(copy, metadata);
    }
    return super.transform(value, metadata);
  }
}
