import type { ColumnType, Generated } from 'kysely';

export interface AptTradeTable {
    id: Generated<number>;
    sgg_code: string;
    sgg_name: string;
    umd_name: string;
    apt_name: string;
    // pg는 numeric을 문자열로 돌려준다
    exclusive_area: ColumnType<string, string | number, string | number>;
    floor: number;
    deal_amount: number;
    deal_date: ColumnType<Date, string | Date, string | Date>;
    build_year: number | null;
}

export interface ConversationTable {
    id: Generated<string>;
    created_at: Generated<Date>;
}

export interface MessageTable {
    id: Generated<number>;
    conversation_id: string;
    role: 'user' | 'assistant';
    content: string;
    sql: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read_tokens: number | null;
    cache_creation_tokens: number | null;
    created_at: Generated<Date>;
}

export interface Database {
    apt_trade: AptTradeTable;
    conversation: ConversationTable;
    message: MessageTable;
}
