export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2"
  }
  public: {
    Tables: {
      license_keys: {
        Row: {
          created_at: string
          created_by: string | null
          duration_days: number | null
          expires_at: string | null
          hwid: string | null
          id: string
          is_used: boolean
          key_code: string
          revoked_at: string | null
          used_by: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          duration_days?: number | null
          expires_at?: string | null
          hwid?: string | null
          id?: string
          is_used?: boolean
          key_code: string
          revoked_at?: string | null
          used_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          duration_days?: number | null
          expires_at?: string | null
          hwid?: string | null
          id?: string
          is_used?: boolean
          key_code?: string
          revoked_at?: string | null
          used_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "license_keys_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "license_keys_used_by_fkey"
            columns: ["used_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          channel: string
          content: string
          created_at: string
          id: string
          preset_payload: Json | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel: string
          content: string
          created_at?: string
          id?: string
          preset_payload?: Json | null
          user_id: string
        }
        Update: {
          channel?: string
          content?: string
          created_at?: string
          id?: string
          preset_payload?: Json | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      overlays: {
        Row: {
          config_json: NonNullable<Json>
          id: string
          is_active: boolean
          name: string
          type: string
          updated_at: string
          user_id: string
        }
        Insert: {
          config_json?: NonNullable<Json>
          id?: string
          is_active?: boolean
          name: string
          type: string
          updated_at?: string
          user_id: string
        }
        Update: {
          config_json?: NonNullable<Json>
          id?: string
          is_active?: boolean
          name?: string
          type?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "overlays_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          banner_url: string | null
          bio: string | null
          created_at: string
          hwid: string | null
          id: string
          premium_until: string | null
          role: string
          theme_config: NonNullable<Json>
          tier: string
          username: string
        }
        Insert: {
          avatar_url?: string | null
          banner_url?: string | null
          bio?: string | null
          created_at?: string
          hwid?: string | null
          id: string
          premium_until?: string | null
          role?: string
          theme_config?: NonNullable<Json>
          tier?: string
          username: string
        }
        Update: {
          avatar_url?: string | null
          banner_url?: string | null
          bio?: string | null
          created_at?: string
          hwid?: string | null
          id?: string
          premium_until?: string | null
          role?: string
          theme_config?: NonNullable<Json>
          tier?: string
          username?: string
        }
        Relationships: []
      }
      stream_configs: {
        Row: {
          id: string
          user_id: string
          stream_key_token: string
          stream_token: string
          webhook_token: string
          overlay_theme: string
          alert_duration: number
          alert_duration_ms: number
          tts_enabled: boolean
          tts_lang: string
          tts_rate: number
          sound_enabled: boolean
          auto_queue_enabled: boolean
          priority_queue_enabled: boolean
          min_priority_amount: number
          min_queue_amount: number
          priority_queue_amount: number
          highlight_donors: boolean
          spam_filter_enabled: boolean
          show_queue: boolean
          show_chat: boolean
          show_donations: boolean
          show_alert: boolean
          custom_html: string | null
          custom_css: string | null
          queue_tiers: Json
          alert_config: Json
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          stream_key_token?: string
          stream_token?: string
          webhook_token?: string
          overlay_theme?: string
          alert_duration?: number
          alert_duration_ms?: number
          tts_enabled?: boolean
          tts_lang?: string
          tts_rate?: number
          sound_enabled?: boolean
          auto_queue_enabled?: boolean
          priority_queue_enabled?: boolean
          min_priority_amount?: number
          min_queue_amount?: number
          priority_queue_amount?: number
          highlight_donors?: boolean
          spam_filter_enabled?: boolean
          show_queue?: boolean
          show_chat?: boolean
          show_donations?: boolean
          show_alert?: boolean
          custom_html?: string | null
          custom_css?: string | null
          queue_tiers?: Json
          alert_config?: Json
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          stream_key_token?: string
          stream_token?: string
          webhook_token?: string
          overlay_theme?: string
          alert_duration?: number
          alert_duration_ms?: number
          tts_enabled?: boolean
          tts_lang?: string
          tts_rate?: number
          sound_enabled?: boolean
          auto_queue_enabled?: boolean
          priority_queue_enabled?: boolean
          min_priority_amount?: number
          min_queue_amount?: number
          priority_queue_amount?: number
          highlight_donors?: boolean
          spam_filter_enabled?: boolean
          show_queue?: boolean
          show_chat?: boolean
          show_donations?: boolean
          show_alert?: boolean
          custom_html?: string | null
          custom_css?: string | null
          queue_tiers?: Json
          alert_config?: Json
          updated_at?: string
        }
        Relationships: []
      }
      donations: {
        Row: {
          id: string
          user_id: string
          donor_name: string
          amount: number
          currency: string
          message: string | null
          platform: string
          is_played: boolean
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          donor_name: string
          amount?: number
          currency?: string
          message?: string | null
          platform?: string
          is_played?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          donor_name?: string
          amount?: number
          currency?: string
          message?: string | null
          platform?: string
          is_played?: boolean
          created_at?: string
        }
        Relationships: []
      }
      play_queue: {
        Row: {
          id: string
          user_id: string
          viewer_name: string
          game_id_ign: string
          tier: string
          tier_name: string
          tier_color: string
          priority_order: number
          donation_amount: number
          status: string
          position: number
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          viewer_name: string
          game_id_ign?: string
          tier?: string
          tier_name?: string
          tier_color?: string
          priority_order?: number
          donation_amount?: number
          status?: string
          position?: number
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          viewer_name?: string
          game_id_ign?: string
          tier?: string
          tier_name?: string
          tier_color?: string
          priority_order?: number
          donation_amount?: number
          status?: string
          position?: number
          created_at?: string
        }
        Relationships: []
      }
      stream_chat: {
        Row: {
          id: string
          user_id: string
          author_name: string
          content: string
          platform: string
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          author_name: string
          content: string
          platform?: string
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          author_name?: string
          content?: string
          platform?: string
          created_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_generate_license_keys: {
        Args: { p_count: number; p_duration_days: number }
        Returns: {
          created_at: string
          created_by: string | null
          duration_days: number | null
          expires_at: string | null
          hwid: string | null
          id: string
          is_used: boolean
          key_code: string
          revoked_at: string | null
          used_by: string | null
        }[]
      }
      admin_revoke_license_key: {
        Args: { p_key_id: string }
        Returns: {
          created_at: string
          created_by: string | null
          duration_days: number | null
          expires_at: string | null
          hwid: string | null
          id: string
          is_used: boolean
          key_code: string
          revoked_at: string | null
          used_by: string | null
        }
      }
      get_my_profile: {
        Args: Record<PropertyKey, never>
        Returns: {
          avatar_url: string | null
          banner_url: string | null
          bio: string | null
          created_at: string
          hwid: string | null
          id: string
          premium_until: string | null
          role: string
          theme_config: NonNullable<Json>
          tier: string
          username: string
        }
      }
      is_admin: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      redeem_license_key: {
        Args: { p_hwid?: string; p_key_code: string }
        Returns: Json
      }
      get_or_create_stream_config: {
        Args: Record<PropertyKey, never>
        Returns: Database["public"]["Tables"]["stream_configs"]["Row"]
      }
      rotate_stream_token: {
        Args: Record<PropertyKey, never>
        Returns: Database["public"]["Tables"]["stream_configs"]["Row"]
      }
      get_overlay_snapshot: {
        Args: { p_token: string }
        Returns: Json
      }
      mark_donation_played: {
        Args: { p_token: string; p_donation_id: string }
        Returns: boolean
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
