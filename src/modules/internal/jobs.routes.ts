import { Router } from "express";
import { authorizeInternalJob } from "./internal-auth.js";
import { jobsController } from "./jobs.controller.js";

const router = Router();

router.post("/daily", authorizeInternalJob, (req, res, next) => {
  void jobsController.daily(req, res, next);
});

export { router as internalJobsRouter };
