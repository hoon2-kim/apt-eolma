import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { ChatModule } from './chat/chat.module';
import { AppExceptionFilter } from './common/app-exception.filter';
import { DatabaseModule } from './db/database.module';

@Module({
    imports: [DatabaseModule, ChatModule],
    // main.ts의 useGlobalFilters 대신 여기 두어야 e2e(AppModule로 띄움)에서도 같은 필터가 돈다
    providers: [{ provide: APP_FILTER, useClass: AppExceptionFilter }],
})
export class AppModule {}
