require("dotenv").config();
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const Joi = require("joi");
const multer = require("multer");
const starterCourses = require("./starterCourses");
const app = express();

// Render sets PORT for us; fall back to 3001 when running locally
const PORT = process.env.PORT || 3001;

const CATEGORIES = ["Budgeting", "Investing", "Debt", "Retirement", "Taxes"];
const LEVELS = ["Beginner", "Intermediate", "Advanced"];

//lets the react site on github pages use this server
app.use(cors());
app.use(express.json());

//serves the api page (public/index.html), the starter images, and uploaded pictures
app.use(express.static("public"));

/* ---------- Database ---------- */

const courseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    category: { type: String, required: true },
    instructor: { type: String, required: true },
    duration: { type: String, required: true },
    lessons: { type: Number, required: true },
    level: { type: String, required: true },
    description: { type: String, required: true },
    img_name: { type: String, required: true },
  },
  { versionKey: false }
);

const Course = mongoose.model("Course", courseSchema);

//only fills the database when it has no courses, so saved changes are never overwritten
const addStarterCourses = async () => {
  const count = await Course.countDocuments();
  if (count === 0) {
    await Course.insertMany(starterCourses);
    console.log("Added the starter courses");
  }
};

//the Atlas connection string lives in .env locally and in Render's environment settings
mongoose
  .connect(process.env.MONGODB_URI, { dbName: "testdb" })
  .then(() => {
    console.log("Connected to mongodb...");
    return addStarterCourses();
  })
  .catch((err) => console.error("could not connect to mongodb...", err));

/* ---------- Picture Uploads ---------- */

//allowed picture types and the file ending each one is saved with
const imageTypes = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

//git doesn't keep empty folders, so make it when the server starts
fs.mkdirSync("public/uploads", { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: "public/uploads",
    //a unique name so two pictures can't replace each other
    filename: (req, file, cb) => {
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}${imageTypes[file.mimetype]}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (imageTypes[file.mimetype]) {
      cb(null, true);
    } else {
      const error = new Error("The picture must be a JPG, PNG, WebP, or GIF.");
      error.status = 400;
      cb(error);
    }
  },
});

//deletes an uploaded picture that is no longer needed (never the starter images)
const removePicture = (imgName) => {
  if (imgName && imgName.startsWith("uploads/")) {
    fs.unlink(`public/${imgName}`, () => {});
  }
};

/* ---------- Requests ---------- */

//these rules match the client side checks in the react CourseForm
const validateCourse = (course) => {
  const schema = Joi.object({
    title: Joi.string().trim().min(3).max(60).required(),
    category: Joi.string().valid(...CATEGORIES).required(),
    instructor: Joi.string().trim().min(3).max(60).required(),
    duration: Joi.string()
      .trim()
      .pattern(/^\d{1,2}h [0-5]\dm$/)
      .required()
      .messages({ "string.pattern.base": '"duration" must look like 2h 30m' }),
    lessons: Joi.number().integer().min(1).max(50).required(),
    level: Joi.string().valid(...LEVELS).required(),
    description: Joi.string().trim().min(10).max(200).required(),
  });

  return schema.validate(course);
};

//sends a failed response and throws away the picture that came with the request
const sendError = (req, res, status, message) => {
  if (req.file) removePicture(`uploads/${req.file.filename}`);
  res.status(status).send({ success: false, message });
};

//passes database errors to the error handler at the bottom
const handle = (route) => (req, res, next) => route(req, res).catch(next);

app.get("/api/courses", handle(async (req, res) => {
  res.json(await Course.find().sort("_id"));
}));

app.post("/api/courses", upload.single("img"), handle(async (req, res) => {
  const result = validateCourse(req.body);

  if (result.error) {
    sendError(req, res, 400, result.error.details[0].message);
    return;
  }

  if (!req.file) {
    sendError(req, res, 400, "A picture is required.");
    return;
  }

  const course = await Course.create({
    ...result.value,
    img_name: `uploads/${req.file.filename}`,
  });
  res.status(200).send({ success: true, course });
}));

app.put("/api/courses/:id", upload.single("img"), handle(async (req, res) => {
  const result = validateCourse(req.body);

  if (result.error) {
    sendError(req, res, 400, result.error.details[0].message);
    return;
  }

  //keep the old picture unless a new one was uploaded
  const changes = { ...result.value };
  if (req.file) changes.img_name = `uploads/${req.file.filename}`;

  //findByIdAndUpdate gives back the course from before the change
  const oldCourse = mongoose.isValidObjectId(req.params.id)
    ? await Course.findByIdAndUpdate(req.params.id, changes)
    : null;

  if (!oldCourse) {
    sendError(req, res, 404, "That course could not be found.");
    return;
  }

  if (req.file) removePicture(oldCourse.img_name);
  res.status(200).send({ success: true, course: { ...oldCourse.toObject(), ...changes } });
}));

app.delete("/api/courses/:id", handle(async (req, res) => {
  const course = mongoose.isValidObjectId(req.params.id)
    ? await Course.findByIdAndDelete(req.params.id)
    : null;

  if (!course) {
    sendError(req, res, 404, "That course could not be found.");
    return;
  }

  removePicture(course.img_name);
  res.status(200).send({ success: true, course });
}));

//upload and database errors end up here, so the client always gets json back
app.use((err, req, res, next) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    sendError(req, res, 400, "The picture must be 5 MB or smaller.");
  } else if (err.status === 400 || err instanceof multer.MulterError) {
    sendError(req, res, 400, err.message);
  } else {
    console.error(err);
    sendError(req, res, 500, "Something went wrong on the server. Please try again.");
  }
});

app.listen(PORT, () => {
  console.log(`MoneyWise server listening on port ${PORT}`);
});
