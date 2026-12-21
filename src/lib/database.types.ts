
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
            "system_claim_jobs":
{ Args: { "max_jobs"?: number }; Returns: Database["public"]['Tables']["jobs"]['Row'][]
                          SetofOptions: {
        from: "*"
        to: "jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"system_finish_job":
{ Args: { "error"?: string,"job_id": string,"ok": boolean }; Returns: string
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
            "bookings": {
                  Row: {
                    "booked_by_person_id": string | null,"club_id": string,"created_at": string,"ended_at": string | null,"game_id": string,"id": string,"person_id": string,"spot_id": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "booked_by_person_id"?: string | null,"club_id": string,"created_at"?: string,"ended_at"?: string | null,"game_id": string,"id"?: string,"person_id": string,"spot_id": string,"status"?: string
                  }
                  Update: {
                    "booked_by_person_id"?: string | null,"club_id"?: string,"created_at"?: string,"ended_at"?: string | null,"game_id"?: string,"id"?: string,"person_id"?: string,"spot_id"?: string,"status"?: string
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
      foreignKeyName: "bookings_person_id_fkey"
      columns: ["person_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_spot_game_fkey"
      columns: ["spot_id","game_id"]
isOneToOne: false
      referencedRelation: "spots"
      referencedColumns: ["id","game_id"]
    }
                  ]
                },"club_members": {
                  Row: {
                    "club_id": string,"created_at": string,"display_name": string,"id": string,"member_kind": string,"person_id": string,"role": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "club_id": string,"created_at"?: string,"display_name": string,"id"?: string,"member_kind": string,"person_id": string,"role"?: string,"status"?: string
                  }
                  Update: {
                    "club_id"?: string,"created_at"?: string,"display_name"?: string,"id"?: string,"member_kind"?: string,"person_id"?: string,"role"?: string,"status"?: string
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
                    "created_at": string,"currency": string,"id": string,"name": string,"slug": string,"time_zone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency"?: string,"id"?: string,"name": string,"slug": string,"time_zone"?: string
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"id"?: string,"name"?: string,"slug"?: string,"time_zone"?: string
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
                },"games": {
                  Row: {
                    "club_id": string,"created_at": string,"duration_minutes": number,"field_cost_sen": number | null,"field_id": string,"id": string,"player_limit": number,"players_per_side": number,"positions_matter": boolean,"price_sen": number,"starts_at": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "club_id": string,"created_at"?: string,"duration_minutes"?: number,"field_cost_sen"?: number | null,"field_id": string,"id"?: string,"player_limit": number,"players_per_side": number,"positions_matter"?: boolean,"price_sen": number,"starts_at": string,"status"?: string
                  }
                  Update: {
                    "club_id"?: string,"created_at"?: string,"duration_minutes"?: number,"field_cost_sen"?: number | null,"field_id"?: string,"id"?: string,"player_limit"?: number,"players_per_side"?: number,"positions_matter"?: boolean,"price_sen"?: number,"starts_at"?: string,"status"?: string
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
                },"spots": {
                  Row: {
                    "club_id": string,"created_at": string,"game_id": string,"id": string,"price_sen": number | null,"role": string,"slot_no": number,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "club_id": string,"created_at"?: string,"game_id": string,"id"?: string,"price_sen"?: number | null,"role": string,"slot_no": number,"status"?: string
                  }
                  Update: {
                    "club_id"?: string,"created_at"?: string,"game_id"?: string,"id"?: string,"price_sen"?: number | null,"role"?: string,"slot_no"?: number,"status"?: string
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
                }
          }
          Views: {
            [_ in never]: never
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
