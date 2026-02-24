import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from '@elastic/elasticsearch';

@Injectable()
export class ElasticsearchService {
  public client: Client;
  public index: string;

  constructor(private config: ConfigService) {
    const node = this.config.get<string>('ELASTIC_URL')!;
    this.index = this.config.get<string>('ELASTIC_INDEX') || 'products';
    this.client = new Client({ node });
  }
}
