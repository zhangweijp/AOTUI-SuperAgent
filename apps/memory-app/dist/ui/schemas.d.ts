export declare const PublishedMemorySchema: {
    readonly title: 'Memory';
    readonly type: 'object';
    readonly properties: {
        readonly id: {
            readonly type: 'string';
            readonly minLength: 1;
            readonly maxLength: 64;
        };
        readonly preview: {
            readonly type: 'string';
            readonly maxLength: 160;
        };
        readonly content: {
            readonly type: 'string';
            readonly minLength: 1;
            readonly maxLength: 2000;
        };
        readonly occurredAt: {
            readonly type: 'integer';
            readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
            readonly minimum: -8640000000000000;
            readonly maximum: 8640000000000000;
        };
        readonly createdAt: {
            readonly type: 'integer';
            readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
            readonly minimum: -8640000000000000;
            readonly maximum: 8640000000000000;
        };
        readonly updatedAt: {
            readonly type: 'integer';
            readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
            readonly minimum: -8640000000000000;
            readonly maximum: 8640000000000000;
        };
        readonly keywords: {
            readonly type: 'array';
            readonly items: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 80;
            };
            readonly minItems: 1;
            readonly maxItems: 24;
        };
        readonly sources: {
            readonly type: 'array';
            readonly items: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 256;
            };
            readonly maxItems: 8;
        };
        readonly reason: {
            readonly type: 'string';
            readonly minLength: 1;
            readonly maxLength: 512;
            readonly description: 'Why this memory is worth keeping for future work.';
        };
    };
    readonly required: readonly ['id'];
    readonly additionalProperties: false;
};
export declare const PublishedMemoryListSchema: {
    readonly type: 'array';
    readonly items: {
        readonly title: 'Memory';
        readonly type: 'object';
        readonly properties: {
            readonly id: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 64;
            };
            readonly preview: {
                readonly type: 'string';
                readonly maxLength: 160;
            };
            readonly content: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 2000;
            };
            readonly occurredAt: {
                readonly type: 'integer';
                readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                readonly minimum: -8640000000000000;
                readonly maximum: 8640000000000000;
            };
            readonly createdAt: {
                readonly type: 'integer';
                readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                readonly minimum: -8640000000000000;
                readonly maximum: 8640000000000000;
            };
            readonly updatedAt: {
                readonly type: 'integer';
                readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                readonly minimum: -8640000000000000;
                readonly maximum: 8640000000000000;
            };
            readonly keywords: {
                readonly type: 'array';
                readonly items: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 80;
                };
                readonly minItems: 1;
                readonly maxItems: 24;
            };
            readonly sources: {
                readonly type: 'array';
                readonly items: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 256;
                };
                readonly maxItems: 8;
            };
            readonly reason: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 512;
                readonly description: 'Why this memory is worth keeping for future work.';
            };
        };
        readonly required: readonly ['id'];
        readonly additionalProperties: false;
    };
    readonly maxItems: 50;
};
export declare const SearchSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly ids: {
            readonly type: 'array';
            readonly items: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 64;
            };
            readonly minItems: 1;
            readonly maxItems: 20;
        };
        readonly query: {
            readonly type: 'string';
            readonly maxLength: 256;
        };
        readonly time: {
            readonly type: 'object';
            readonly properties: {
                readonly field: {
                    readonly type: 'string';
                    readonly enum: readonly ['createdAt', 'updatedAt', 'occurredAt'];
                };
                readonly from: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly to: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
            };
            readonly required: readonly ['field'];
            readonly additionalProperties: false;
        };
        readonly sort: {
            readonly type: 'string';
            readonly enum: readonly ['relevance', 'newest', 'oldest'];
        };
        readonly limit: {
            readonly type: 'integer';
            readonly minimum: 1;
            readonly maximum: 20;
        };
    };
    readonly additionalProperties: false;
};
export declare const ReadSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly memories: {
            readonly type: 'array';
            readonly items: {
                readonly title: 'Memory';
                readonly type: 'object';
                readonly properties: {
                    readonly id: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 64;
                    };
                    readonly preview: {
                        readonly type: 'string';
                        readonly maxLength: 160;
                    };
                    readonly content: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 2000;
                    };
                    readonly occurredAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly createdAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly updatedAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly keywords: {
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 80;
                        };
                        readonly minItems: 1;
                        readonly maxItems: 24;
                    };
                    readonly sources: {
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 256;
                        };
                        readonly maxItems: 8;
                    };
                    readonly reason: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 512;
                        readonly description: 'Why this memory is worth keeping for future work.';
                    };
                };
                readonly required: readonly ['id'];
                readonly additionalProperties: false;
            };
            readonly minItems: 1;
            readonly maxItems: 20;
        };
        readonly detail: {
            readonly type: 'string';
            readonly enum: readonly ['content', 'full'];
        };
    };
    readonly required: readonly ['memories'];
    readonly additionalProperties: false;
};
export declare const WriteSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly content: {
            readonly type: 'string';
            readonly minLength: 1;
            readonly maxLength: 2000;
        };
        readonly reason: {
            readonly type: 'string';
            readonly minLength: 1;
            readonly maxLength: 512;
            readonly description: 'Why this memory is worth keeping for future work.';
        };
        readonly keywords: {
            readonly type: 'array';
            readonly items: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 80;
            };
            readonly minItems: 1;
            readonly maxItems: 24;
        };
        readonly occurredAt: {
            readonly type: 'integer';
            readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
            readonly minimum: -8640000000000000;
            readonly maximum: 8640000000000000;
        };
        readonly sources: {
            readonly type: 'array';
            readonly items: {
                readonly type: 'string';
                readonly minLength: 1;
                readonly maxLength: 256;
            };
            readonly maxItems: 8;
        };
    };
    readonly required: readonly ['content', 'reason', 'keywords'];
    readonly additionalProperties: false;
};
export declare const UpdateSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly memory: {
            readonly title: 'Memory';
            readonly type: 'object';
            readonly properties: {
                readonly id: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 64;
                };
                readonly preview: {
                    readonly type: 'string';
                    readonly maxLength: 160;
                };
                readonly content: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 2000;
                };
                readonly occurredAt: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly createdAt: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly updatedAt: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly keywords: {
                    readonly type: 'array';
                    readonly items: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 80;
                    };
                    readonly minItems: 1;
                    readonly maxItems: 24;
                };
                readonly sources: {
                    readonly type: 'array';
                    readonly items: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                    readonly maxItems: 8;
                };
                readonly reason: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 512;
                    readonly description: 'Why this memory is worth keeping for future work.';
                };
            };
            readonly required: readonly ['id'];
            readonly additionalProperties: false;
        };
        readonly patch: {
            readonly type: 'object';
            readonly properties: {
                readonly content: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 2000;
                };
                readonly reason: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 512;
                    readonly description: 'Why this memory is worth keeping for future work.';
                };
                readonly keywords: {
                    readonly type: 'array';
                    readonly items: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 80;
                    };
                    readonly minItems: 1;
                    readonly maxItems: 24;
                };
                readonly occurredAt: {
                    readonly anyOf: readonly [{
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    }, {
                        readonly type: 'null';
                    }];
                };
                readonly sources: {
                    readonly anyOf: readonly [{
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 256;
                        };
                        readonly maxItems: 8;
                    }, {
                        readonly type: 'null';
                    }];
                };
            };
            readonly additionalProperties: false;
        };
    };
    readonly required: readonly ['memory', 'patch'];
    readonly additionalProperties: false;
};
export declare const MemorySelectionSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly memory: {
            readonly title: 'Memory';
            readonly type: 'object';
            readonly properties: {
                readonly id: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 64;
                };
                readonly preview: {
                    readonly type: 'string';
                    readonly maxLength: 160;
                };
                readonly content: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 2000;
                };
                readonly occurredAt: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly createdAt: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly updatedAt: {
                    readonly type: 'integer';
                    readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                    readonly minimum: -8640000000000000;
                    readonly maximum: 8640000000000000;
                };
                readonly keywords: {
                    readonly type: 'array';
                    readonly items: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 80;
                    };
                    readonly minItems: 1;
                    readonly maxItems: 24;
                };
                readonly sources: {
                    readonly type: 'array';
                    readonly items: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                    readonly maxItems: 8;
                };
                readonly reason: {
                    readonly type: 'string';
                    readonly minLength: 1;
                    readonly maxLength: 512;
                    readonly description: 'Why this memory is worth keeping for future work.';
                };
            };
            readonly required: readonly ['id'];
            readonly additionalProperties: false;
        };
    };
    readonly required: readonly ['memory'];
    readonly additionalProperties: false;
};
export declare const MemoriesSelectionSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly memories: {
            readonly type: 'array';
            readonly items: {
                readonly title: 'Memory';
                readonly type: 'object';
                readonly properties: {
                    readonly id: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 64;
                    };
                    readonly preview: {
                        readonly type: 'string';
                        readonly maxLength: 160;
                    };
                    readonly content: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 2000;
                    };
                    readonly occurredAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly createdAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly updatedAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly keywords: {
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 80;
                        };
                        readonly minItems: 1;
                        readonly maxItems: 24;
                    };
                    readonly sources: {
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 256;
                        };
                        readonly maxItems: 8;
                    };
                    readonly reason: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 512;
                        readonly description: 'Why this memory is worth keeping for future work.';
                    };
                };
                readonly required: readonly ['id'];
                readonly additionalProperties: false;
            };
            readonly minItems: 1;
            readonly maxItems: 20;
        };
    };
    readonly required: readonly ['memories'];
    readonly additionalProperties: false;
};
export declare const UnpinSchema: {
    readonly type: 'object';
    readonly properties: {
        readonly memories: {
            readonly type: 'array';
            readonly items: {
                readonly title: 'Memory';
                readonly type: 'object';
                readonly properties: {
                    readonly id: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 64;
                    };
                    readonly preview: {
                        readonly type: 'string';
                        readonly maxLength: 160;
                    };
                    readonly content: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 2000;
                    };
                    readonly occurredAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly createdAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly updatedAt: {
                        readonly type: 'integer';
                        readonly description: 'Unix timestamp in milliseconds since 1970-01-01T00:00:00Z. Use a JSON integer, not Unix seconds or an ISO date string.';
                        readonly minimum: -8640000000000000;
                        readonly maximum: 8640000000000000;
                    };
                    readonly keywords: {
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 80;
                        };
                        readonly minItems: 1;
                        readonly maxItems: 24;
                    };
                    readonly sources: {
                        readonly type: 'array';
                        readonly items: {
                            readonly type: 'string';
                            readonly minLength: 1;
                            readonly maxLength: 256;
                        };
                        readonly maxItems: 8;
                    };
                    readonly reason: {
                        readonly type: 'string';
                        readonly minLength: 1;
                        readonly maxLength: 512;
                        readonly description: 'Why this memory is worth keeping for future work.';
                    };
                };
                readonly required: readonly ['id'];
                readonly additionalProperties: false;
            };
            readonly minItems: 1;
            readonly maxItems: 20;
        };
        readonly keepRecalled: {
            readonly type: 'boolean';
            readonly description: 'Controls what happens to unpinned memories in active context (stored records are never deleted). Defaults to true: moves them into RecalledMemories so they remain visible for the current task. Set to false only to drop them from active context immediately without moving them to RecalledMemories.';
        };
    };
    readonly required: readonly ['memories'];
    readonly additionalProperties: false;
};
