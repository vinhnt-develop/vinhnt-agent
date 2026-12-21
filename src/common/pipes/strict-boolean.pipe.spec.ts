import 'reflect-metadata';
import { ArgumentMetadata } from '@nestjs/common';
import { IsBoolean, IsNumber, IsOptional, IsString } from 'class-validator';
import { StrictBooleanPipe } from './strict-boolean.pipe';

class TestDto {
  @IsOptional()
  @IsBoolean()
  flag?: boolean;

  @IsOptional()
  @IsString()
  text?: string;

  @IsOptional()
  @IsNumber()
  count?: number;
}

const pipe = new StrictBooleanPipe({
  whitelist: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});

const meta = {
  type: 'body',
  metatype: TestDto,
  data: undefined,
} as ArgumentMetadata;

describe('StrictBooleanPipe', () => {
  it('parses "false" as false instead of Boolean("false") === true', async () => {
    const out = (await pipe.transform({ flag: 'false' }, meta)) as TestDto;
    expect(out.flag).toBe(false);
  });

  it('parses "true" as true', async () => {
    const out = (await pipe.transform({ flag: 'true' }, meta)) as TestDto;
    expect(out.flag).toBe(true);
  });

  it('does not touch string fields that happen to contain "false"', async () => {
    const out = (await pipe.transform({ text: 'false' }, meta)) as TestDto;
    expect(out.text).toBe('false');
  });

  it('keeps implicit numeric conversion working', async () => {
    const out = (await pipe.transform({ count: '42' }, meta)) as TestDto;
    expect(out.count).toBe(42);
  });
});
