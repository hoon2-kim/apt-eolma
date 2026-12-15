import { Module } from '@nestjs/common';

import { ChatModule } from './chat/chat.module';
import { DatabaseModule } from './db/database.module';

@Module({ imports: [DatabaseModule, ChatModule] })
export class AppModule {}
