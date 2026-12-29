
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "api": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "add_field":
{ Args: { "address"?: string,"map_url"?: string,"name": string,"request_id": string }; Returns: Json
                           },
"admin_add_booking":
{ Args: { "expected_offer_id"?: string,"game_id": string,"person_id"?: string,"request_id": string,"slot_no": number,"walk_up_name"?: string,"walk_up_phone"?: string }; Returns: Json
                           },
"admin_add_waiting":
{ Args: { "game_id": string,"person_id"?: string,"request_id": string,"walk_up_name"?: string,"walk_up_phone"?: string }; Returns: Json
                           },
"admin_move_booking":
{ Args: { "booking_id": string,"expected_holder_booking_id"?: string,"expected_offer_id"?: string,"request_id": string,"slot_no": number }; Returns: Json
                           },
"admin_move_waiting":
{ Args: { "before_entry_id"?: string,"entry_id": string,"request_id": string }; Returns: Json
                           },
"admin_remove_booking":
{ Args: { "booking_id": string,"dropped_late"?: boolean,"request_id": string }; Returns: Json
                           },
"admin_remove_waiting":
{ Args: { "entry_id": string,"request_id": string }; Returns: Json
                           },
"answer_handover":
{ Args: { "accept": boolean,"handover_id": string,"request_id": string }; Returns: Json
                           },
"approve_proof":
{ Args: { "amount_sen": number,"proof_id": string,"request_id": string,"version": number }; Returns: Json
                           },
"book_spot":
{ Args: { "game_id": string,"request_id": string,"slot_no"?: number }; Returns: Json
                           },
"cancel_game":
{ Args: { "game_id": string,"request_id": string,"stop_series": boolean }; Returns: Json
                           },
"cash_held":
{ Args: { "person_id"?: string }; Returns: Json
                           },
"cash_receivers":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"clear_no_show":
{ Args: { "booking_id": string,"request_id": string }; Returns: Json
                           },
"club_qr_path":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"complete_sign_up":
{ Args: { "display_name": string,"favourite_position"?: string,"request_id": string }; Returns: Json
                           },
"create_game":
{ Args: { "cancel_hours"?: number,"duration_minutes": number,"field_cost_sen"?: number,"field_id": string,"formation": string,"hold_minutes"?: number,"keepers_open_hours": number,"local_date": string,"local_start": string,"name"?: string,"payment_timing"?: string,"player_limit": number,"players_per_side": number,"positions_matter": boolean,"price_sen": number,"repeat_weekly": boolean,"request_id": string }; Returns: Json
                           },
"game_pay_board":
{ Args: { "game_id": string }; Returns: Json
                           },
"import_statement":
{ Args: { "bank": string,"lines": Json,"pending_upload_id": string,"request_id": string }; Returns: Json
                           },
"join_waitlist":
{ Args: { "game_id": string,"request_id": string }; Returns: Json
                           },
"leave_game":
{ Args: { "accept_late"?: boolean,"game_id": string,"request_id": string }; Returns: Json
                           },
"leave_waitlist":
{ Args: { "game_id": string,"request_id": string }; Returns: Json
                           },
"let_off":
{ Args: { "booking_id": string,"reason": string,"request_id": string }; Returns: Json
                           },
"mark_no_show":
{ Args: { "booking_id": string,"request_id": string,"still_owes": boolean }; Returns: Json
                           },
"mark_notices_read":
{ Args: { "notice_ids": (string)[] }; Returns: number
                           },
"merge_people":
{ Args: { "keep_person_id": string,"merge_person_id": string,"request_id": string }; Returns: Json
                           },
"move_my_booking":
{ Args: { "game_id": string,"request_id": string,"slot_no": number }; Returns: Json
                           },
"move_phone":
{ Args: { "person_id": string,"phone": string,"request_id": string }; Returns: Json
                           },
"my_balance":
{ Args: Record<PropertyKey, never>; Returns: {
              "credit_sen": number,"owed_sen": number
            }[]
                           },
"my_booking_pay_state":
{ Args: { "game_id": string }; Returns: {
              "booking_id": string,"dropped_late": boolean,"owed_sen": number,"paid_by_name": string,"reject_reason": string,"state": string
            }[]
                           },
"my_pay_status":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"my_record":
{ Args: { "page"?: number }; Returns: Json
                           },
"offer_spot":
{ Args: { "game_id": string,"request_id": string,"to_person_id": string }; Returns: Json
                           },
"owed_list":
{ Args: { "page"?: number }; Returns: Json
                           },
"pay_screen":
{ Args: { "booking_id"?: string,"person_id"?: string,"targets"?: Json }; Returns: Json
                           },
"person_money":
{ Args: { "person_id"?: string }; Returns: Json
                           },
"player_record":
{ Args: { "member_id": string,"page"?: number }; Returns: Json
                           },
"proof_detail":
{ Args: { "proof_id": string }; Returns: Json
                           },
"proof_image":
{ Args: { "proof_id": string }; Returns: string
                           },
"proof_queue":
{ Args: { "page"?: number }; Returns: Json
                           },
"record_cash":
{ Args: { "amount_sen": number,"booking_id"?: string,"payer_person_id": string,"proof_id"?: string,"received_by_person_id"?: string,"request_id": string }; Returns: Json
                           },
"record_handover":
{ Args: { "amount_sen": number,"from_person_id": string,"note"?: string,"request_id": string }; Returns: Json
                           },
"record_refund":
{ Args: { "amount_sen": number,"method": string,"note"?: string,"paid_by_person_id"?: string,"payer_person_id": string,"request_id": string }; Returns: Json
                           },
"reject_proof":
{ Args: { "proof_id": string,"reason": string,"request_id": string,"version": number }; Returns: Json
                           },
"remind_unpaid":
{ Args: { "game_id": string,"request_id": string }; Returns: Json
                           },
"retry_notice":
{ Args: { "notice_id": string,"request_id": string }; Returns: Json
                           },
"save_cancel_settings":
{ Args: { "cancel_hours": number,"hand_over_on": boolean,"late_part_percent": number,"late_rule": string,"request_id": string }; Returns: Json
                           },
"save_notice_settings":
{ Args: { "chase_every_days": number,"game_reminder_hours": number,"quiet_end": string,"quiet_start": string,"request_id": string }; Returns: Json
                           },
"save_notice_switches":
{ Args: { "notify_next_game": boolean,"remind_games": boolean }; Returns: Json
                           },
"save_payment_settings":
{ Args: { "bank_account_holder"?: string,"bank_account_no"?: string,"bank_name"?: string,"pay_block_days"?: number,"pay_due_days"?: number,"payee_names": (string)[],"qr_pending_upload_id"?: string,"remove_qr"?: boolean,"request_id": string }; Returns: Json
                           },
"save_waitlist_settings":
{ Args: { "offer_minutes": number,"request_id": string,"rush_hours": number }; Returns: Json
                           },
"search_members_for_pay":
{ Args: { "search": string }; Returns: {
              "display_name": string,"person_id": string
            }[]
                           },
"send_proof":
{ Args: { "claimed_amount_sen": number,"method": string,"pending_upload_id": string,"request_id": string,"sender_person_id"?: string,"targets": Json }; Returns: Json
                           },
"set_block_exempt":
{ Args: { "note"?: string,"on": boolean,"person_id": string,"request_id": string }; Returns: Json
                           },
"set_helper_powers":
{ Args: { "member_id": string,"powers": (string)[],"request_id": string }; Returns: Json
                           },
"set_role":
{ Args: { "member_id": string,"request_id": string,"role": string }; Returns: Json
                           },
"start_upload":
{ Args: { "ext": string,"fingerprint": string,"purpose": string }; Returns: Json
                           },
"statement_view":
{ Args: { "page"?: number }; Returns: Json
                           },
"stop_game":
{ Args: { "expected_version": number,"game_id": string,"price_sen": number,"request_id": string }; Returns: Json
                           },
"stop_series":
{ Args: { "game_id": string,"request_id": string }; Returns: Json
                           },
"system_add_charge":
{ Args: { "amount_sen": number,"booking_id"?: string,"club_id": string,"kind": string,"person_id": string,"pot": string,"reason"?: string,"request_id": string }; Returns: Json
                           },
"system_answer_waitlist":
{ Args: { "answer": string,"entry_id": string,"phone": string,"request_id": string }; Returns: Json
                           },
"system_auto_reply":
{ Args: { "phone": string }; Returns: Json
                           },
"system_balance":
{ Args: { "club_id": string,"person_id": string }; Returns: {
              "credit_sen": number,"owed_sen": number
            }[]
                           },
"system_blocked_payers":
{ Args: { "club_id": string }; Returns: {
              "overdue_since": string,"owed_sen": number,"person_id": string
            }[]
                           },
"system_claim_jobs":
{ Args: { "max_jobs"?: number }; Returns: Database["public"]['Tables']["jobs"]['Row'][]
                          SetofOptions: {
        from: "*"
        to: "jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"system_failed_notice_count":
{ Args: { "club_id": string,"viewer_person_id": string }; Returns: number
                           },
"system_finish_job":
{ Args: { "error"?: string,"job_id": string,"ok": boolean }; Returns: string
                           },
"system_handover_view":
{ Args: { "game_id": string,"viewer_person_id": string }; Returns: Json
                           },
"system_handovers_waiting_for":
{ Args: { "person_id": string }; Returns: (string)[]
                           },
"system_leave_terms":
{ Args: { "game_id": string,"viewer_person_id": string }; Returns: Json
                           },
"system_list_activity":
{ Args: { "actor_filter"?: string,"after_created_at"?: string,"after_id"?: string,"area"?: string,"club_id": string,"family_person_id"?: string,"game_id"?: string,"max_rows"?: number,"viewer_person_id": string }; Returns: {
              "action": string,"actor_kind": string,"actor_name": string,"actor_person_id": string,"after": Json,"area": string,"before": Json,"can_undo": boolean,"created_at": string,"game_field_name": string,"game_id": string,"game_starts_at": string,"id": string,"imported": boolean,"original": Json,"people": Json,"reason": string,"undoes_activity_id": string,"undone": Json
            }[]
                           },
"system_list_messages":
{ Args: { "after_created_at"?: string,"after_id"?: string,"club_id": string,"failed_only"?: boolean,"max_rows"?: number,"viewer_person_id": string }; Returns: {
              "about_name": string,"created_at": string,"display_name": string,"failure_reason": string,"game_id": string,"id": string,"kind": string,"last4": string,"person_id": string,"send_after": string,"status_at": string,"whatsapp_status": string
            }[]
                           },
"system_list_my_notices":
{ Args: { "after_created_at"?: string,"after_id"?: string,"club_id": string,"max_rows"?: number,"viewer_person_id": string }; Returns: {
              "about_person_id": string,"booking_id": string,"created_at": string,"game_id": string,"id": string,"kind": string,"proof_id": string,"read_at": string,"send_after": string,"values": Json,"whatsapp_status": string
            }[]
                           },
"system_list_players":
{ Args: { "after_key"?: string,"after_member_id"?: string,"club_id": string,"except_member_id"?: string,"max_rows"?: number,"search"?: string }; Returns: {
              "display_name": string,"last4": string,"member_id": string,"member_kind": string,"name_key": string,"person_id": string,"role": string,"status": string
            }[]
                           },
"system_money_by_pot":
{ Args: { "club_id": string,"from_time": string,"to_time": string }; Returns: {
              "charged_sen": number,"open_sen": number,"pot": string,"settled_grant_sen": number,"settled_money_sen": number
            }[]
                           },
"system_notice_failed":
{ Args: { "notice_id": string,"reason": string }; Returns: undefined
                           },
"system_notice_sent":
{ Args: { "notice_id": string,"sid": string }; Returns: undefined
                           },
"system_notice_status":
{ Args: { "notice_id": string,"reason"?: string,"sid": string,"status": string }; Returns: undefined
                           },
"system_notice_switches":
{ Args: { "club_id": string,"viewer_person_id": string }; Returns: Json
                           },
"system_phone_free":
{ Args: { "phone": string }; Returns: boolean
                           },
"system_prepare_notice":
{ Args: { "notice_id": string }; Returns: Json
                           },
"system_reading_source":
{ Args: { "proof_id": string }; Returns: Json
                           },
"system_record_payment":
{ Args: { "amount_sen": number,"charge_ids"?: (string)[],"club_id": string,"direction": string,"method": string,"note"?: string,"payer_person_id": string,"received_at"?: string,"received_by_person_id"?: string,"request_id": string }; Returns: Json
                           },
"system_reverse_charge":
{ Args: { "charge_id": string,"reason": string,"request_id": string }; Returns: Json
                           },
"system_reverse_payment":
{ Args: { "payment_id": string,"reason": string,"request_id": string }; Returns: Json
                           },
"system_save_reading":
{ Args: { "fields": Json,"model"?: string,"proof_id": string }; Returns: Json
                           },
"system_session_alive":
{ Args: { "session_id": string }; Returns: boolean
                           },
"system_set_owner":
{ Args: { "club_id": string,"display_name": string,"phone": string,"request_id": string }; Returns: Json
                           },
"system_unpaid_reminder_state":
{ Args: { "game_id": string,"viewer_person_id": string }; Returns: Json
                           },
"system_unread_notice_count":
{ Args: { "club_id": string,"viewer_person_id": string }; Returns: number
                           },
"system_waitlist_queue":
{ Args: { "game_id": string,"viewer_person_id": string }; Returns: Json
                           },
"system_waitlist_view":
{ Args: { "game_id": string,"viewer_person_id": string }; Returns: Json
                           },
"undo_activity":
{ Args: { "activity_id": string,"reason"?: string,"request_id": string }; Returns: Json
                           },
"undo_merge":
{ Args: { "merge_id": string,"request_id": string }; Returns: Json
                           },
"update_game":
{ Args: { "apply_to": string,"cancel_hours"?: number,"duration_minutes": number,"expected_version": number,"field_cost_sen"?: number,"field_id": string,"formation": string,"game_id": string,"hold_minutes"?: number,"keepers_open_hours": number,"local_date": string,"local_start": string,"move_booking_ids"?: (string)[],"name"?: string,"payment_timing"?: string,"player_limit": number,"players_per_side": number,"positions_matter": boolean,"price_sen": number,"repeat_weekly": boolean,"reprice_booked"?: boolean,"request_id": string }; Returns: Json
                           },
"withdraw_handover":
{ Args: { "handover_id": string,"request_id": string }; Returns: Json
                           },
"withdraw_proof":
{ Args: { "proof_id": string,"request_id": string,"version": number }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "activity": {
                  Row: {
                    "action": string,"actor_kind": string,"actor_person_id": string | null,"after": NonNullable<Json>,"area": string,"before": NonNullable<Json>,"booking_id": string | null,"charge_id": string | null,"club_id": string,"created_at": string,"game_id": string | null,"id": string,"imported": boolean,"member_id": string | null,"payment_id": string | null,"reason": string | null,"request_id": string | null,"undoes_activity_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_kind": string,"actor_person_id"?: string | null,"after"?: NonNullable<Json>,"area": string,"before"?: NonNullable<Json>,"booking_id"?: string | null,"charge_id"?: string | null,"club_id": string,"created_at"?: string,"game_id"?: string | null,"id"?: string,"imported"?: boolean,"member_id"?: string | null,"payment_id"?: string | null,"reason"?: string | null,"request_id"?: string | null,"undoes_activity_id"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_kind"?: string,"actor_person_id"?: string | null,"after"?: NonNullable<Json>,"area"?: string,"before"?: NonNullable<Json>,"booking_id"?: string | null,"charge_id"?: string | null,"club_id"?: string,"created_at"?: string,"game_id"?: string | null,"id"?: string,"imported"?: boolean,"member_id"?: string | null,"payment_id"?: string | null,"reason"?: string | null,"request_id"?: string | null,"undoes_activity_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "activity_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_charge_id_fkey"
      columns: ["charge_id"]
isOneToOne: false
      referencedRelation: "charge_states"
      referencedColumns: ["charge_id"]
    },{
      foreignKeyName: "activity_charge_id_fkey"
      columns: ["charge_id"]
isOneToOne: false
      referencedRelation: "charges"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_game_id_fkey"
      columns: ["game_id"]
isOneToOne: false
      referencedRelation: "games"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "club_members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payment_states"
      referencedColumns: ["payment_id"]
    },{
      foreignKeyName: "activity_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_undoes_activity_id_fkey"
      columns: ["undoes_activity_id"]
isOneToOne: false
      referencedRelation: "activity"
      referencedColumns: ["id"]
    }
                  ]
                },"activity_people": {
                  Row: {
                    "activity_id": string,"person_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "activity_id": string,"person_id": string
                  }
                  Update: {
                    "activity_id"?: string,"person_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "activity_people_activity_id_fkey"
      columns: ["activity_id"]
isOneToOne: false
      referencedRelation: "activity"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_people_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"allocations": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"amount_sen": number,"charge_id": string,"club_id": string,"created_at": string,"id": string,"payment_id": string,"reverses_allocation_id": string | null,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"amount_sen": number,"charge_id": string,"club_id": string,"created_at"?: string,"id"?: string,"payment_id": string,"reverses_allocation_id"?: string | null,"source": string
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"amount_sen"?: number,"charge_id"?: string,"club_id"?: string,"created_at"?: string,"id"?: string,"payment_id"?: string,"reverses_allocation_id"?: string | null,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "allocations_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allocations_charge_id_fkey"
      columns: ["charge_id"]
isOneToOne: false
      referencedRelation: "charge_states"
      referencedColumns: ["charge_id"]
    },{
      foreignKeyName: "allocations_charge_id_fkey"
      columns: ["charge_id"]
isOneToOne: false
      referencedRelation: "charges"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allocations_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allocations_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payment_states"
      referencedColumns: ["payment_id"]
    },{
      foreignKeyName: "allocations_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "allocations_reverses_allocation_id_fkey"
      columns: ["reverses_allocation_id"]
isOneToOne: false
      referencedRelation: "allocations"
      referencedColumns: ["id"]
    }
                  ]
                },"bank_statement_lines": {
                  Row: {
                    "amount_sen": number,"club_id": string,"created_at": string,"description": string,"id": string,"line_key": string,"line_no": number,"match_state": string,"matched_proof_id": string | null,"posted_at": string,"reference": string | null,"statement_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_sen": number,"club_id": string,"created_at"?: string,"description": string,"id"?: string,"line_key": string,"line_no": number,"match_state"?: string,"matched_proof_id"?: string | null,"posted_at": string,"reference"?: string | null,"statement_id": string
                  }
                  Update: {
                    "amount_sen"?: number,"club_id"?: string,"created_at"?: string,"description"?: string,"id"?: string,"line_key"?: string,"line_no"?: number,"match_state"?: string,"matched_proof_id"?: string | null,"posted_at"?: string,"reference"?: string | null,"statement_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_statement_lines_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_statement_lines_matched_proof_id_fkey"
      columns: ["matched_proof_id"]
isOneToOne: false
      referencedRelation: "payment_proofs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_statement_lines_statement_id_fkey"
      columns: ["statement_id"]
isOneToOne: false
      referencedRelation: "bank_statements"
      referencedColumns: ["id"]
    }
                  ]
                },"bank_statements": {
                  Row: {
                    "bank": string,"club_id": string,"created_at": string,"id": string,"line_count": number,"path": string,"period_from": string,"period_to": string,"uploaded_by_person_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bank": string,"club_id": string,"created_at"?: string,"id"?: string,"line_count": number,"path": string,"period_from": string,"period_to": string,"uploaded_by_person_id": string
                  }
                  Update: {
                    "bank"?: string,"club_id"?: string,"created_at"?: string,"id"?: string,"line_count"?: number,"path"?: string,"period_from"?: string,"period_to"?: string,"uploaded_by_person_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_statements_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_statements_uploaded_by_person_id_fkey"
      columns: ["uploaded_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"bookings": {
                  Row: {
                    "booked_by_person_id": string | null,"club_id": string,"counts_as_refill": boolean,"created_at": string,"ended_at": string | null,"free_until": string,"game_id": string,"hold_restarted_by_withdraw": boolean,"hold_until": string | null,"id": string,"late_drop_at": string | null,"late_rule": string | null,"let_off_sen": number | null,"no_show_at": string | null,"no_show_by_person_id": string | null,"owed_before_stop_sen": number | null,"person_id": string,"refilled_by_booking_id": string | null,"spot_id": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "booked_by_person_id"?: string | null,"club_id": string,"counts_as_refill"?: boolean,"created_at"?: string,"ended_at"?: string | null,"free_until"?: string,"game_id": string,"hold_restarted_by_withdraw"?: boolean,"hold_until"?: string | null,"id"?: string,"late_drop_at"?: string | null,"late_rule"?: string | null,"let_off_sen"?: number | null,"no_show_at"?: string | null,"no_show_by_person_id"?: string | null,"owed_before_stop_sen"?: number | null,"person_id": string,"refilled_by_booking_id"?: string | null,"spot_id": string,"status"?: string
                  }
                  Update: {
                    "booked_by_person_id"?: string | null,"club_id"?: string,"counts_as_refill"?: boolean,"created_at"?: string,"ended_at"?: string | null,"free_until"?: string,"game_id"?: string,"hold_restarted_by_withdraw"?: boolean,"hold_until"?: string | null,"id"?: string,"late_drop_at"?: string | null,"late_rule"?: string | null,"let_off_sen"?: number | null,"no_show_at"?: string | null,"no_show_by_person_id"?: string | null,"owed_before_stop_sen"?: number | null,"person_id"?: string,"refilled_by_booking_id"?: string | null,"spot_id"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bookings_booked_by_person_id_fkey"
      columns: ["booked_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_no_show_by_person_id_fkey"
      columns: ["no_show_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_refilled_by_booking_id_fkey"
      columns: ["refilled_by_booking_id"]
isOneToOne: true
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_spot_game_fkey"
      columns: ["spot_id","game_id"]
isOneToOne: false
      referencedRelation: "spots"
      referencedColumns: ["id","game_id"]
    }
                  ]
                },"cash_handovers": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"amount_sen": number,"club_id": string,"created_at": string,"from_person_id": string,"id": string,"note": string | null,"reverses_handover_id": string | null,"to_person_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"amount_sen": number,"club_id": string,"created_at"?: string,"from_person_id": string,"id"?: string,"note"?: string | null,"reverses_handover_id"?: string | null,"to_person_id": string
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"amount_sen"?: number,"club_id"?: string,"created_at"?: string,"from_person_id"?: string,"id"?: string,"note"?: string | null,"reverses_handover_id"?: string | null,"to_person_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cash_handovers_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_handovers_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_handovers_from_person_id_fkey"
      columns: ["from_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_handovers_reverses_handover_id_fkey"
      columns: ["reverses_handover_id"]
isOneToOne: false
      referencedRelation: "cash_handovers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_handovers_to_person_id_fkey"
      columns: ["to_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"charges": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"amount_sen": number,"booking_id": string | null,"club_id": string,"created_at": string,"id": string,"kind": string,"payer_person_id": string,"person_id": string,"pot": string,"reason": string | null,"reverses_charge_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"amount_sen": number,"booking_id"?: string | null,"club_id": string,"created_at"?: string,"id"?: string,"kind": string,"payer_person_id": string,"person_id": string,"pot": string,"reason"?: string | null,"reverses_charge_id"?: string | null
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"amount_sen"?: number,"booking_id"?: string | null,"club_id"?: string,"created_at"?: string,"id"?: string,"kind"?: string,"payer_person_id"?: string,"person_id"?: string,"pot"?: string,"reason"?: string | null,"reverses_charge_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "charges_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_payer_person_id_fkey"
      columns: ["payer_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_reverses_charge_id_fkey"
      columns: ["reverses_charge_id"]
isOneToOne: false
      referencedRelation: "charge_states"
      referencedColumns: ["charge_id"]
    },{
      foreignKeyName: "charges_reverses_charge_id_fkey"
      columns: ["reverses_charge_id"]
isOneToOne: false
      referencedRelation: "charges"
      referencedColumns: ["id"]
    }
                  ]
                },"club_members": {
                  Row: {
                    "block_exempt": boolean,"block_exempt_note": string | null,"club_id": string,"created_at": string,"display_name": string,"favourite_position": string | null,"id": string,"member_kind": string,"notify_next_game": boolean,"person_id": string,"remind_games": boolean,"role": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "block_exempt"?: boolean,"block_exempt_note"?: string | null,"club_id": string,"created_at"?: string,"display_name": string,"favourite_position"?: string | null,"id"?: string,"member_kind": string,"notify_next_game"?: boolean,"person_id": string,"remind_games"?: boolean,"role"?: string,"status"?: string
                  }
                  Update: {
                    "block_exempt"?: boolean,"block_exempt_note"?: string | null,"club_id"?: string,"created_at"?: string,"display_name"?: string,"favourite_position"?: string | null,"id"?: string,"member_kind"?: string,"notify_next_game"?: boolean,"person_id"?: string,"remind_games"?: boolean,"role"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "club_members_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "club_members_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"clubs": {
                  Row: {
                    "allowed_phone_countries": (string)[],"bank_account_holder": string | null,"bank_account_no": string | null,"bank_name": string | null,"cancel_hours": number,"chase_every_days": number,"created_at": string,"currency": string,"game_reminder_hours": number,"hand_over_on": boolean,"id": string,"late_part_percent": number,"late_rule": string,"name": string,"offer_minutes": number,"pay_block_days": number,"pay_due_days": number,"payee_names": (string)[],"payment_qr_path": string | null,"quiet_end": string,"quiet_start": string,"rush_hours": number,"slug": string,"time_zone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "allowed_phone_countries"?: (string)[],"bank_account_holder"?: string | null,"bank_account_no"?: string | null,"bank_name"?: string | null,"cancel_hours"?: number,"chase_every_days"?: number,"created_at"?: string,"currency"?: string,"game_reminder_hours"?: number,"hand_over_on"?: boolean,"id"?: string,"late_part_percent"?: number,"late_rule"?: string,"name": string,"offer_minutes"?: number,"pay_block_days"?: number,"pay_due_days"?: number,"payee_names"?: (string)[],"payment_qr_path"?: string | null,"quiet_end"?: string,"quiet_start"?: string,"rush_hours"?: number,"slug": string,"time_zone"?: string
                  }
                  Update: {
                    "allowed_phone_countries"?: (string)[],"bank_account_holder"?: string | null,"bank_account_no"?: string | null,"bank_name"?: string | null,"cancel_hours"?: number,"chase_every_days"?: number,"created_at"?: string,"currency"?: string,"game_reminder_hours"?: number,"hand_over_on"?: boolean,"id"?: string,"late_part_percent"?: number,"late_rule"?: string,"name"?: string,"offer_minutes"?: number,"pay_block_days"?: number,"pay_due_days"?: number,"payee_names"?: (string)[],"payment_qr_path"?: string | null,"quiet_end"?: string,"quiet_start"?: string,"rush_hours"?: number,"slug"?: string,"time_zone"?: string
                  }
                  Relationships: [
                    
                  ]
                },"fields": {
                  Row: {
                    "address": string | null,"archived_at": string | null,"club_id": string,"created_at": string,"id": string,"map_url": string | null,"name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"archived_at"?: string | null,"club_id": string,"created_at"?: string,"id"?: string,"map_url"?: string | null,"name": string
                  }
                  Update: {
                    "address"?: string | null,"archived_at"?: string | null,"club_id"?: string,"created_at"?: string,"id"?: string,"map_url"?: string | null,"name"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fields_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    }
                  ]
                },"game_series": {
                  Row: {
                    "cancel_hours": number,"club_id": string,"created_at": string,"duration_minutes": number,"field_cost_sen": number | null,"field_id": string,"formation": string,"id": string,"keepers_open_hours": number,"name": string | null,"player_limit": number,"players_per_side": number,"positions_matter": boolean,"price_sen": number,"start_time": string,"stopped_at": string | null,"weekday": number
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_hours"?: number,"club_id": string,"created_at"?: string,"duration_minutes": number,"field_cost_sen"?: number | null,"field_id": string,"formation": string,"id"?: string,"keepers_open_hours"?: number,"name"?: string | null,"player_limit": number,"players_per_side": number,"positions_matter": boolean,"price_sen": number,"start_time": string,"stopped_at"?: string | null,"weekday": number
                  }
                  Update: {
                    "cancel_hours"?: number,"club_id"?: string,"created_at"?: string,"duration_minutes"?: number,"field_cost_sen"?: number | null,"field_id"?: string,"formation"?: string,"id"?: string,"keepers_open_hours"?: number,"name"?: string | null,"player_limit"?: number,"players_per_side"?: number,"positions_matter"?: boolean,"price_sen"?: number,"start_time"?: string,"stopped_at"?: string | null,"weekday"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "game_series_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "game_series_field_id_fkey"
      columns: ["field_id"]
isOneToOne: false
      referencedRelation: "fields"
      referencedColumns: ["id"]
    }
                  ]
                },"games": {
                  Row: {
                    "cancel_hours": number,"club_id": string,"created_at": string,"duration_minutes": number,"field_cost_sen": number | null,"field_id": string,"formation": string,"hold_minutes": number | null,"id": string,"keepers_open_hours": number,"name": string | null,"payment_timing": string,"player_limit": number,"players_per_side": number,"positions_matter": boolean,"price_sen": number,"series_id": string | null,"starts_at": string,"status": string,"stopped_at": string | null,"stopped_price_sen": number | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_hours"?: number,"club_id": string,"created_at"?: string,"duration_minutes"?: number,"field_cost_sen"?: number | null,"field_id": string,"formation": string,"hold_minutes"?: number | null,"id"?: string,"keepers_open_hours"?: number,"name"?: string | null,"payment_timing"?: string,"player_limit": number,"players_per_side": number,"positions_matter"?: boolean,"price_sen": number,"series_id"?: string | null,"starts_at": string,"status"?: string,"stopped_at"?: string | null,"stopped_price_sen"?: number | null,"version"?: number
                  }
                  Update: {
                    "cancel_hours"?: number,"club_id"?: string,"created_at"?: string,"duration_minutes"?: number,"field_cost_sen"?: number | null,"field_id"?: string,"formation"?: string,"hold_minutes"?: number | null,"id"?: string,"keepers_open_hours"?: number,"name"?: string | null,"payment_timing"?: string,"player_limit"?: number,"players_per_side"?: number,"positions_matter"?: boolean,"price_sen"?: number,"series_id"?: string | null,"starts_at"?: string,"status"?: string,"stopped_at"?: string | null,"stopped_price_sen"?: number | null,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "games_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "games_field_id_fkey"
      columns: ["field_id"]
isOneToOne: false
      referencedRelation: "fields"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "games_series_id_fkey"
      columns: ["series_id"]
isOneToOne: false
      referencedRelation: "game_series"
      referencedColumns: ["id"]
    }
                  ]
                },"helper_powers": {
                  Row: {
                    "club_id": string,"created_at": string,"granted_by_person_id": string | null,"id": string,"member_id": string,"power": string,"revoked_at": string | null,"revoked_by_person_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "club_id": string,"created_at"?: string,"granted_by_person_id"?: string | null,"id"?: string,"member_id": string,"power": string,"revoked_at"?: string | null,"revoked_by_person_id"?: string | null
                  }
                  Update: {
                    "club_id"?: string,"created_at"?: string,"granted_by_person_id"?: string | null,"id"?: string,"member_id"?: string,"power"?: string,"revoked_at"?: string | null,"revoked_by_person_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "helper_powers_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "helper_powers_granted_by_person_id_fkey"
      columns: ["granted_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "helper_powers_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "club_members"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "helper_powers_revoked_by_person_id_fkey"
      columns: ["revoked_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"jobs": {
                  Row: {
                    "created_at": string,"due_at": string,"finished_at": string | null,"id": string,"kind": string,"last_error": string | null,"lease_until": string | null,"payload": NonNullable<Json>,"record_id": string | null,"runner": string,"status": string,"tries": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"due_at"?: string,"finished_at"?: string | null,"id"?: string,"kind": string,"last_error"?: string | null,"lease_until"?: string | null,"payload"?: NonNullable<Json>,"record_id"?: string | null,"runner": string,"status"?: string,"tries"?: number
                  }
                  Update: {
                    "created_at"?: string,"due_at"?: string,"finished_at"?: string | null,"id"?: string,"kind"?: string,"last_error"?: string | null,"lease_until"?: string | null,"payload"?: NonNullable<Json>,"record_id"?: string | null,"runner"?: string,"status"?: string,"tries"?: number
                  }
                  Relationships: [
                    
                  ]
                },"notice_templates": {
                  Row: {
                    "content_sid": string,"kind": string,"locale": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content_sid": string,"kind": string,"locale": string,"updated_at"?: string
                  }
                  Update: {
                    "content_sid"?: string,"kind"?: string,"locale"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"notices": {
                  Row: {
                    "about_person_id": string | null,"activity_id": string | null,"booking_id": string | null,"club_id": string,"created_at": string,"dedupe_key": string,"failure_reason": string | null,"game_id": string | null,"id": string,"kind": string,"person_id": string,"proof_id": string | null,"read_at": string | null,"replaced_sids": (string)[],"send_after": string,"status_at": string,"urgent": boolean,"values": NonNullable<Json>,"whatsapp_sid": string | null,"whatsapp_status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "about_person_id"?: string | null,"activity_id"?: string | null,"booking_id"?: string | null,"club_id": string,"created_at"?: string,"dedupe_key": string,"failure_reason"?: string | null,"game_id"?: string | null,"id"?: string,"kind": string,"person_id": string,"proof_id"?: string | null,"read_at"?: string | null,"replaced_sids"?: (string)[],"send_after"?: string,"status_at"?: string,"urgent"?: boolean,"values"?: NonNullable<Json>,"whatsapp_sid"?: string | null,"whatsapp_status": string
                  }
                  Update: {
                    "about_person_id"?: string | null,"activity_id"?: string | null,"booking_id"?: string | null,"club_id"?: string,"created_at"?: string,"dedupe_key"?: string,"failure_reason"?: string | null,"game_id"?: string | null,"id"?: string,"kind"?: string,"person_id"?: string,"proof_id"?: string | null,"read_at"?: string | null,"replaced_sids"?: (string)[],"send_after"?: string,"status_at"?: string,"urgent"?: boolean,"values"?: NonNullable<Json>,"whatsapp_sid"?: string | null,"whatsapp_status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notices_about_person_id_fkey"
      columns: ["about_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notices_activity_id_fkey"
      columns: ["activity_id"]
isOneToOne: false
      referencedRelation: "activity"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notices_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notices_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notices_game_id_fkey"
      columns: ["game_id"]
isOneToOne: false
      referencedRelation: "games"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notices_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notices_proof_id_fkey"
      columns: ["proof_id"]
isOneToOne: false
      referencedRelation: "payment_proofs"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_draws": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"amount_sen": number,"club_id": string,"created_at": string,"id": string,"out_payment_id": string,"reverses_draw_id": string | null,"source_payment_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"amount_sen": number,"club_id": string,"created_at"?: string,"id"?: string,"out_payment_id": string,"reverses_draw_id"?: string | null,"source_payment_id": string
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"amount_sen"?: number,"club_id"?: string,"created_at"?: string,"id"?: string,"out_payment_id"?: string,"reverses_draw_id"?: string | null,"source_payment_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payment_draws_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_draws_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_draws_out_payment_id_fkey"
      columns: ["out_payment_id"]
isOneToOne: false
      referencedRelation: "payment_states"
      referencedColumns: ["payment_id"]
    },{
      foreignKeyName: "payment_draws_out_payment_id_fkey"
      columns: ["out_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_draws_reverses_draw_id_fkey"
      columns: ["reverses_draw_id"]
isOneToOne: false
      referencedRelation: "payment_draws"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_draws_source_payment_id_fkey"
      columns: ["source_payment_id"]
isOneToOne: false
      referencedRelation: "payment_states"
      referencedColumns: ["payment_id"]
    },{
      foreignKeyName: "payment_draws_source_payment_id_fkey"
      columns: ["source_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_proof_targets": {
                  Row: {
                    "booking_id": string | null,"club_id": string,"created_at": string,"id": string,"kind": string,"person_id": string | null,"position": number,"proof_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "booking_id"?: string | null,"club_id": string,"created_at"?: string,"id"?: string,"kind": string,"person_id"?: string | null,"position": number,"proof_id": string
                  }
                  Update: {
                    "booking_id"?: string | null,"club_id"?: string,"created_at"?: string,"id"?: string,"kind"?: string,"person_id"?: string | null,"position"?: number,"proof_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payment_proof_targets_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_proof_targets_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_proof_targets_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_proof_targets_proof_id_fkey"
      columns: ["proof_id"]
isOneToOne: false
      referencedRelation: "payment_proofs"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_proofs": {
                  Row: {
                    "claimed_amount_sen": number,"club_id": string,"created_at": string,"decided_at": string | null,"decided_by_person_id": string | null,"fingerprint": string,"id": string,"method": string,"path": string,"person_id": string,"reject_reason": string | null,"status": string,"stored_hash": string | null,"uploaded_by_person_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "claimed_amount_sen": number,"club_id": string,"created_at"?: string,"decided_at"?: string | null,"decided_by_person_id"?: string | null,"fingerprint": string,"id"?: string,"method": string,"path": string,"person_id": string,"reject_reason"?: string | null,"status"?: string,"stored_hash"?: string | null,"uploaded_by_person_id": string,"version"?: number
                  }
                  Update: {
                    "claimed_amount_sen"?: number,"club_id"?: string,"created_at"?: string,"decided_at"?: string | null,"decided_by_person_id"?: string | null,"fingerprint"?: string,"id"?: string,"method"?: string,"path"?: string,"person_id"?: string,"reject_reason"?: string | null,"status"?: string,"stored_hash"?: string | null,"uploaded_by_person_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "payment_proofs_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_proofs_decided_by_person_id_fkey"
      columns: ["decided_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_proofs_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_proofs_uploaded_by_person_id_fkey"
      columns: ["uploaded_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"payments": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"amount_sen": number,"club_id": string,"created_at": string,"direction": string,"id": string,"method": string,"note": string | null,"payer_person_id": string,"proof_id": string | null,"received_at": string,"received_by_person_id": string | null,"reverses_payment_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"amount_sen": number,"club_id": string,"created_at"?: string,"direction": string,"id"?: string,"method": string,"note"?: string | null,"payer_person_id": string,"proof_id"?: string | null,"received_at"?: string,"received_by_person_id"?: string | null,"reverses_payment_id"?: string | null
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"amount_sen"?: number,"club_id"?: string,"created_at"?: string,"direction"?: string,"id"?: string,"method"?: string,"note"?: string | null,"payer_person_id"?: string,"proof_id"?: string | null,"received_at"?: string,"received_by_person_id"?: string | null,"reverses_payment_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "payments_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_payer_person_id_fkey"
      columns: ["payer_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_proof_id_fkey"
      columns: ["proof_id"]
isOneToOne: false
      referencedRelation: "payment_proofs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_received_by_person_id_fkey"
      columns: ["received_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_reverses_payment_id_fkey"
      columns: ["reverses_payment_id"]
isOneToOne: false
      referencedRelation: "payment_states"
      referencedColumns: ["payment_id"]
    },{
      foreignKeyName: "payments_reverses_payment_id_fkey"
      columns: ["reverses_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    }
                  ]
                },"pending_uploads": {
                  Row: {
                    "created_at": string,"expires_at": string,"fingerprint": string,"id": string,"path": string,"person_id": string,"purpose": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"expires_at"?: string,"fingerprint": string,"id"?: string,"path": string,"person_id": string,"purpose": string
                  }
                  Update: {
                    "created_at"?: string,"expires_at"?: string,"fingerprint"?: string,"id"?: string,"path"?: string,"person_id"?: string,"purpose"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pending_uploads_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"people": {
                  Row: {
                    "auth_user_id": string | null,"created_at": string,"full_name": string | null,"id": string,"locale": string,"merged_into_id": string | null,"phone": string | null,"removed_at": string | null,"responsible_person_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_user_id"?: string | null,"created_at"?: string,"full_name"?: string | null,"id"?: string,"locale"?: string,"merged_into_id"?: string | null,"phone"?: string | null,"removed_at"?: string | null,"responsible_person_id"?: string | null
                  }
                  Update: {
                    "auth_user_id"?: string | null,"created_at"?: string,"full_name"?: string | null,"id"?: string,"locale"?: string,"merged_into_id"?: string | null,"phone"?: string | null,"removed_at"?: string | null,"responsible_person_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "people_merged_into_id_fkey"
      columns: ["merged_into_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "people_responsible_person_id_fkey"
      columns: ["responsible_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"person_merges": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"created_at": string,"id": string,"loser_person_id": string,"moved": NonNullable<Json>,"undone_at": string | null,"winner_person_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"created_at"?: string,"id"?: string,"loser_person_id": string,"moved"?: NonNullable<Json>,"undone_at"?: string | null,"winner_person_id": string
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"created_at"?: string,"id"?: string,"loser_person_id"?: string,"moved"?: NonNullable<Json>,"undone_at"?: string | null,"winner_person_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_merges_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_merges_loser_person_id_fkey"
      columns: ["loser_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_merges_winner_person_id_fkey"
      columns: ["winner_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"receipt_readings": {
                  Row: {
                    "amount_sen": number | null,"checks": (string)[],"club_id": string,"created_at": string,"model": string | null,"paid_at": string | null,"payee_name": string | null,"proof_id": string,"read_at": string | null,"reference_id": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_sen"?: number | null,"checks"?: (string)[],"club_id": string,"created_at"?: string,"model"?: string | null,"paid_at"?: string | null,"payee_name"?: string | null,"proof_id": string,"read_at"?: string | null,"reference_id"?: string | null,"status"?: string
                  }
                  Update: {
                    "amount_sen"?: number | null,"checks"?: (string)[],"club_id"?: string,"created_at"?: string,"model"?: string | null,"paid_at"?: string | null,"payee_name"?: string | null,"proof_id"?: string,"read_at"?: string | null,"reference_id"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipt_readings_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "receipt_readings_proof_id_fkey"
      columns: ["proof_id"]
isOneToOne: true
      referencedRelation: "payment_proofs"
      referencedColumns: ["id"]
    }
                  ]
                },"request_log": {
                  Row: {
                    "action": string,"actor_kind": string,"actor_person_id": string | null,"created_at": string,"request_id": string,"result": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_kind": string,"actor_person_id"?: string | null,"created_at"?: string,"request_id": string,"result": NonNullable<Json>
                  }
                  Update: {
                    "action"?: string,"actor_kind"?: string,"actor_person_id"?: string | null,"created_at"?: string,"request_id"?: string,"result"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "request_log_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"role_changes": {
                  Row: {
                    "actor_kind": string,"actor_person_id": string | null,"club_id": string,"created_at": string,"id": string,"member_id": string,"new_role": string,"old_role": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_kind": string,"actor_person_id"?: string | null,"club_id": string,"created_at"?: string,"id"?: string,"member_id": string,"new_role": string,"old_role": string
                  }
                  Update: {
                    "actor_kind"?: string,"actor_person_id"?: string | null,"club_id"?: string,"created_at"?: string,"id"?: string,"member_id"?: string,"new_role"?: string,"old_role"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "role_changes_actor_person_id_fkey"
      columns: ["actor_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "role_changes_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "role_changes_member_id_fkey"
      columns: ["member_id"]
isOneToOne: false
      referencedRelation: "club_members"
      referencedColumns: ["id"]
    }
                  ]
                },"spot_handovers": {
                  Row: {
                    "booking_id": string,"club_id": string,"created_at": string,"ended_at": string | null,"from_person_id": string,"game_id": string,"id": string,"new_booking_id": string | null,"status": string,"to_person_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "booking_id": string,"club_id": string,"created_at"?: string,"ended_at"?: string | null,"from_person_id": string,"game_id": string,"id"?: string,"new_booking_id"?: string | null,"status"?: string,"to_person_id": string
                  }
                  Update: {
                    "booking_id"?: string,"club_id"?: string,"created_at"?: string,"ended_at"?: string | null,"from_person_id"?: string,"game_id"?: string,"id"?: string,"new_booking_id"?: string | null,"status"?: string,"to_person_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "spot_handovers_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "spot_handovers_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "spot_handovers_from_person_id_fkey"
      columns: ["from_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "spot_handovers_game_id_fkey"
      columns: ["game_id"]
isOneToOne: false
      referencedRelation: "games"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "spot_handovers_new_booking_id_fkey"
      columns: ["new_booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "spot_handovers_to_person_id_fkey"
      columns: ["to_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"spots": {
                  Row: {
                    "club_id": string,"created_at": string,"freed_at": string | null,"game_id": string,"id": string,"price_sen": number | null,"role": string,"slot_no": number,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "club_id": string,"created_at"?: string,"freed_at"?: string | null,"game_id": string,"id"?: string,"price_sen"?: number | null,"role": string,"slot_no": number,"status"?: string
                  }
                  Update: {
                    "club_id"?: string,"created_at"?: string,"freed_at"?: string | null,"game_id"?: string,"id"?: string,"price_sen"?: number | null,"role"?: string,"slot_no"?: number,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "spots_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "spots_game_id_fkey"
      columns: ["game_id"]
isOneToOne: false
      referencedRelation: "games"
      referencedColumns: ["id"]
    }
                  ]
                },"waitlist_entries": {
                  Row: {
                    "added_by_person_id": string,"booking_id": string | null,"club_id": string,"created_at": string,"ended_at": string | null,"game_id": string,"id": string,"last_lapsed_at": string | null,"person_id": string,"position": number,"rush_told_at": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "added_by_person_id": string,"booking_id"?: string | null,"club_id": string,"created_at"?: string,"ended_at"?: string | null,"game_id": string,"id"?: string,"last_lapsed_at"?: string | null,"person_id": string,"position": number,"rush_told_at"?: string | null,"status"?: string
                  }
                  Update: {
                    "added_by_person_id"?: string,"booking_id"?: string | null,"club_id"?: string,"created_at"?: string,"ended_at"?: string | null,"game_id"?: string,"id"?: string,"last_lapsed_at"?: string | null,"person_id"?: string,"position"?: number,"rush_told_at"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "waitlist_entries_added_by_person_id_fkey"
      columns: ["added_by_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_entries_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_entries_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_entries_game_id_fkey"
      columns: ["game_id"]
isOneToOne: false
      referencedRelation: "games"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_entries_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"waitlist_offers": {
                  Row: {
                    "answered_via": string | null,"club_id": string,"created_at": string,"ended_at": string | null,"entry_id": string,"expires_at": string,"game_id": string,"id": string,"spot_id": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answered_via"?: string | null,"club_id": string,"created_at"?: string,"ended_at"?: string | null,"entry_id": string,"expires_at": string,"game_id": string,"id"?: string,"spot_id": string,"status"?: string
                  }
                  Update: {
                    "answered_via"?: string | null,"club_id"?: string,"created_at"?: string,"ended_at"?: string | null,"entry_id"?: string,"expires_at"?: string,"game_id"?: string,"id"?: string,"spot_id"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "waitlist_offers_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_offers_entry_id_fkey"
      columns: ["entry_id"]
isOneToOne: false
      referencedRelation: "waitlist_entries"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_offers_game_id_fkey"
      columns: ["game_id"]
isOneToOne: false
      referencedRelation: "games"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "waitlist_offers_spot_game_fkey"
      columns: ["spot_id","game_id"]
isOneToOne: false
      referencedRelation: "spots"
      referencedColumns: ["id","game_id"]
    }
                  ]
                },"whatsapp_auto_replies": {
                  Row: {
                    "last_replied_at": string,"phone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "last_replied_at"?: string,"phone": string
                  }
                  Update: {
                    "last_replied_at"?: string,"phone"?: string
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            "charge_states": {
                  Row: {
                    "allocated_sen": number,"amount_sen": number,"booking_id": string | null,"charge_id": string,"club_id": string,"kind": string,"open_sen": number | null,"payer_person_id": string,"person_id": string,"pot": string,"reversed": boolean | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "charges_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_payer_person_id_fkey"
      columns: ["payer_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "charges_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_states": {
                  Row: {
                    "allocated_sen": number,"amount_sen": number,"club_id": string,"direction": string,"drawn_sen": number,"method": string,"payer_person_id": string,"payment_id": string,"reversed": boolean | null,"unused_sen": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "payments_club_id_fkey"
      columns: ["club_id"]
isOneToOne: false
      referencedRelation: "clubs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_payer_person_id_fkey"
      columns: ["payer_person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Functions: {
            [_ in never]: never
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "api": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
