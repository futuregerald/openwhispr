import { useEffect } from "react";
import { forgetPipeline, handlePipelineStatus } from "../stores/postCallPipelineStore";

export function usePostCallPipelineListener() {
  useEffect(() => {
    const api = (window as any).electronAPI;
    const cleanup = api?.onPostCallPipelineStatus?.((payload: any) => {
      handlePipelineStatus(payload);
    });
    const cleanupDeleted = api?.onNoteDeleted?.(({ id }: { id: number }) => {
      forgetPipeline(id);
    });
    return () => {
      cleanup?.();
      cleanupDeleted?.();
    };
  }, []);
}
