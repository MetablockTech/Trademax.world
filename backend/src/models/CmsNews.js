const mongoose = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

/**
 * CMS News Article — the "Daily News Updates" system, fully admin-managed.
 * Latest published articles surface first at /news; each opens at /news/:slug.
 */
const cmsNewsSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    // Unique per broker (index below): two brokers may each have an /about-us.
    slug: { type: String, required: true, lowercase: true, trim: true },
    excerpt: { type: String, default: '' },
    content: { type: String, default: '' }, // sanitized HTML

    category: { type: String, default: 'General', trim: true, index: true },
    author: { type: String, default: '' },
    featuredImageUrl: { type: String, default: '' },
    tags: { type: [String], default: [] },

    status: { type: String, enum: ['DRAFT', 'PUBLISHED'], default: 'DRAFT', index: true },
    publishDate: { type: Date, default: Date.now, index: true },

    language: { type: String, default: 'en', index: true },
    views: { type: Number, default: 0 },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

cmsNewsSchema.pre('save', function (next) {
  if (this.isModified('slug') && this.slug) {
    this.slug = this.slug.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  }
  next();
});

// Public listing: published, newest first.
// Each broker has its own pages; public reads on its domain see only them.
cmsNewsSchema.plugin(tenantScope, { indexes: [{ status: 1 }], site: true });
cmsNewsSchema.index({ slug: 1, tenantId: 1 }, { unique: true });
cmsNewsSchema.index({ status: 1, publishDate: -1 });

module.exports = mongoose.model('CmsNews', cmsNewsSchema);
