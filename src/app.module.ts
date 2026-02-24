import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { ElasticsearchModule } from './elasticsearch/elasticsearch.module';
import { SearchController } from './search.controller';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ElasticsearchModule],
  controllers: [AppController, SearchController],
})
export class AppModule {}
